/*! Icons from Lucide (https://lucide.dev), ISC License, (c) Lucide Icons and Contributors; some derived from Feather, MIT License, (c) Cole Bemis. */
/**
 * The icons the script uses, copied from Lucide 1.94.0 (licence texts:
 * icons.LICENSE) rather than imported: its components are several times larger.
 * To add one, copy its shapes from lucide.dev.
 */
import type { ComponentChildren } from "preact";

export type IconComponent = (props: { size: number }) => ComponentChildren;

/** An icon from its shapes, on a 24 × 24 grid. Hidden from screen readers: the button's label speaks. */
const icon =
    (name: string, shapes: () => ComponentChildren): IconComponent =>
    ({ size }) => (
        <svg
            class={`lucide-${name}`}
            width={size}
            height={size}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
        >
            {shapes()}
        </svg>
    );

export const CircleAlert = icon("circle-alert", () => (
    <>
        <circle cx="12" cy="12" r="10" />
        <line x1="12" x2="12" y1="8" y2="12" />
        <line x1="12" x2="12.01" y1="16" y2="16" />
    </>
));

export const CircleCheck = icon("circle-check", () => (
    <>
        <circle cx="12" cy="12" r="10" />
        <path d="m16 9-5.5 5.5L8 12" />
    </>
));

export const CircleX = icon("circle-x", () => (
    <>
        <circle cx="12" cy="12" r="10" />
        <path d="m15 9-6 6" />
        <path d="m9 9 6 6" />
    </>
));

export const Download = icon("download", () => (
    <>
        <path d="M12 15V3" />
        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
        <path d="m7 10 5 5 5-5" />
    </>
));

export const Link = icon("link", () => (
    <>
        <path d="m11 6 1.5-1.5a5 5 0 0 1 8.415 3.51A5 5 0 0 1 19.5 11.5L18 13" />
        <path d="m13 18-1.5 1.5a5 5 0 0 1-8.415-3.51A5 5 0 0 1 4.5 12.5L6 11" />
        <path d="m9 15 6-6" />
    </>
));

export const LinkBroken = icon("link-broken", () => (
    <>
        <path d="m11 6 1.5-1.5a5 5 0 0 1 8.415 3.51A5 5 0 0 1 19.5 11.5L18 13" />
        <path d="m13 18-1.5 1.5a5 5 0 0 1-8.415-3.51A5 5 0 0 1 4.5 12.5L6 11" />
        <path d="M17 20v2" />
        <path d="M2 7h2" />
        <path d="M20 17h2" />
        <path d="M7 2v2" />
    </>
));

export const LinkOff = icon("link-off", () => (
    <>
        <path d="M11.328 5.672 12.5 4.5a5 5 0 0 1 8.415 3.51A5 5 0 0 1 19.5 11.5l-1.172 1.172" />
        <path d="m13 18-1.5 1.5a5 5 0 0 1-8.415-3.51A5 5 0 0 1 4.5 12.5L6 11" />
        <path d="M14.828 9.172 15 9" />
        <path d="m2 2 20 20" />
        <path d="m9 15 3-3" />
    </>
));

export const LoaderCircle = icon("loader-circle", () => (
    <path d="M21 12a9 9 0 1 1-6.219-8.56" />
));

export const RefreshCw = icon("refresh-cw", () => (
    <>
        <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" />
        <path d="M21 3v5h-5" />
        <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" />
        <path d="M8 16H3v5" />
    </>
));

export const Settings = icon("settings", () => (
    <>
        <path d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915" />
        <circle cx="12" cy="12" r="3" />
    </>
));

export const Trash = icon("trash", () => (
    <>
        <path d="M10 11v6" />
        <path d="M14 11v6" />
        <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
        <path d="M3 6h18" />
        <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
    </>
));

export const Unplug = icon("unplug", () => (
    <>
        <path d="m19 5 3-3" />
        <path d="m2 22 3-3" />
        <path d="M6.3 20.3a2.4 2.4 0 0 0 3.4 0L12 18l-6-6-2.3 2.3a2.4 2.4 0 0 0 0 3.4Z" />
        <path d="M7.5 13.5 10 11" />
        <path d="M10.5 16.5 13 14" />
        <path d="m12 6 6 6 2.3-2.3a2.4 2.4 0 0 0 0-3.4l-2.6-2.6a2.4 2.4 0 0 0-3.4 0Z" />
    </>
));

export const X = icon("x", () => (
    <>
        <path d="M18 6 6 18" />
        <path d="m6 6 12 12" />
    </>
));
