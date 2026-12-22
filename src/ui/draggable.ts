/**
 * Lets the status indicator be dragged anywhere. Its place is kept as offsets
 * from the nearest window corner, and only drawn clamped to the window: it
 * returns to the saved spot when the window grows again.
 */
import { useEffect, useRef, useState } from "preact/hooks";

import {
    type IndicatorPosition,
    indicatorPosition,
    onIndicatorMoved,
} from "@/storage";

/** The indicator's width and height: 24px icon, 8px padding, 1px border. */
const SIZE = 42;
/** A press that moves less than this is a click. */
const DRAG_FROM = 5;
/** Between the indicator and what slides out of it, and around that. */
const GAP = 8;

/** The window without its scrollbars, which fixed elements are placed in. */
const viewport = () => ({
    width: document.documentElement.clientWidth,
    height: document.documentElement.clientHeight,
});

/** `offset` kept so the indicator stays within `length`. */
const fit = (offset: number, length: number) =>
    Math.max(0, Math.min(offset, length - SIZE));

/** The position of an indicator dropped with its top left at `left`, `top`. */
function nearestCorner(left: number, top: number): IndicatorPosition {
    const { width, height } = viewport();
    const onRight = left + SIZE / 2 > width / 2;
    const atBottom = top + SIZE / 2 > height / 2;
    return {
        corner: `${atBottom ? "bottom" : "top"}-${onRight ? "right" : "left"}`,
        x: onRight ? width - SIZE - left : left,
        y: atBottom ? height - SIZE - top : top,
    };
}

/** `position` as drawn: clamped inside the window. */
const drawn = (
    { corner, x, y }: IndicatorPosition,
    { width, height }: ReturnType<typeof viewport>,
): IndicatorPosition => ({ corner, x: fit(x, width), y: fit(y, height) });

/** All four edges, to override the stylesheet's default. */
function edges({ corner }: IndicatorPosition, x: number, y: number) {
    const across = `${x}px`;
    const down = `${y}px`;
    const onRight = corner.endsWith("right");
    const atBottom = corner.startsWith("bottom");
    return {
        left: onRight ? "auto" : across,
        right: onRight ? across : "auto",
        top: atBottom ? "auto" : down,
        bottom: atBottom ? down : "auto",
    };
}

/**
 * The style of what slides out of an indicator drawn at `at`: next to it,
 * toward the page, no wider than the space there. `--room` is the height left
 * for a panel beyond the Settings button.
 */
export function besideStyle(
    at: IndicatorPosition,
    { width, height }: ReturnType<typeof viewport>,
) {
    const x = at.x + SIZE + GAP;
    return {
        ...edges(at, x, at.y),
        maxWidth: `${width - x - GAP}px`,
        "--room": `${height - at.y - SIZE - 2 * GAP}px`,
    };
}

interface Press {
    x: number;
    y: number;
    /** Where in the indicator it was pressed. */
    grabX: number;
    grabY: number;
    moved: boolean;
}

/**
 * The props that move an element, with a `click` that a drag isn't, and where
 * it is drawn (`at` is null in the stylesheet's default place).
 */
export function useDraggable(onClick: () => void, onDrag: () => void) {
    const [saved, setSaved] = useState(indicatorPosition.load);
    const [dragged, setDragged] = useState<IndicatorPosition | null>(null);
    const [size, setSize] = useState(viewport);
    const pressRef = useRef<Press | null>(null);
    /** The last press was a drag, so the click that follows it is not one. */
    const wasDragRef = useRef(false);

    useEffect(() => {
        const resize = () => setSize(viewport());
        const stop = onIndicatorMoved(() => setSaved(indicatorPosition.load()));
        window.addEventListener("resize", resize);
        return () => {
            stop();
            window.removeEventListener("resize", resize);
        };
    }, []);

    /** Where the indicator is while the pointer is at `event`. */
    const under = (event: PointerEvent, { grabX, grabY }: Press) => {
        const { width, height } = viewport();
        return {
            left: fit(event.clientX - grabX, width),
            top: fit(event.clientY - grabY, height),
        };
    };

    const onPointerDown = (
        event: PointerEvent & { currentTarget: HTMLElement },
    ) => {
        wasDragRef.current = false;
        // The main button, a finger or a pen; not a right click.
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        const rect = event.currentTarget.getBoundingClientRect();
        pressRef.current = {
            x: event.clientX,
            y: event.clientY,
            grabX: event.clientX - rect.left,
            grabY: event.clientY - rect.top,
            moved: false,
        };
    };

    const onPointerMove = (event: PointerEvent) => {
        const from = pressRef.current;
        if (!from) return;
        const far = Math.hypot(event.clientX - from.x, event.clientY - from.y);
        if (!from.moved && far < DRAG_FROM) return;
        if (!from.moved) onDrag();
        from.moved = true;
        const { left, top } = under(event, from);
        setDragged({ corner: "top-left", x: left, y: top });
    };

    const onPointerUp = (event: PointerEvent) => {
        const from = pressRef.current;
        pressRef.current = null;
        if (!from?.moved) return;
        wasDragRef.current = true;
        const { left, top } = under(event, from);
        const position = nearestCorner(left, top);
        indicatorPosition.save(position);
        setSaved(position);
        setDragged(null);
    };

    const onPointerCancel = () => {
        pressRef.current = null;
        setDragged(null);
    };

    const position = dragged ?? saved;
    const at = position && drawn(position, size);
    return {
        at,
        size,
        props: {
            style: at ? edges(at, at.x, at.y) : undefined,
            onPointerDown,
            onPointerMove,
            onPointerUp,
            onPointerCancel,
            // Enter or Space after a drag is a click again.
            onKeyDown: () => {
                wasDragRef.current = false;
            },
            onClick: () => {
                if (!wasDragRef.current) onClick();
            },
        },
    };
}
