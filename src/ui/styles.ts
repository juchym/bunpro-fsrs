export const DIALOG_CSS = `
:host { all: initial; }
dialog {
    color-scheme: light dark;
    font: 15px/1.45 system-ui, sans-serif;
    color: CanvasText;
    background: Canvas;
    border: 1px solid color-mix(in srgb, CanvasText 20%, transparent);
    border-radius: 10px;
    padding: 20px 24px;
    width: min(520px, calc(100vw - 32px));
    box-shadow: 0 10px 40px rgb(0 0 0 / 0.3);
}
dialog::backdrop { background: rgb(0 0 0 / 0.4); }
h2 { font-size: 18px; margin: 0 0 12px; }
p { margin: 8px 0; }
label { display: block; margin: 10px 0 4px; font-weight: 600; }
input, select {
    font: inherit;
    width: 100%;
    box-sizing: border-box;
    padding: 6px 8px;
    border-radius: 6px;
    border: 1px solid color-mix(in srgb, CanvasText 30%, transparent);
    background: Field;
    color: FieldText;
}
.hint { font-size: 13px; opacity: 0.7; margin: 4px 0 0; }
.buttons { display: flex; gap: 8px; justify-content: flex-end; margin-top: 18px; }
button {
    font: inherit;
    padding: 6px 14px;
    border-radius: 6px;
    border: 1px solid color-mix(in srgb, CanvasText 30%, transparent);
    background: color-mix(in srgb, CanvasText 6%, Canvas);
    color: inherit;
    cursor: pointer;
}
button.primary { background: #2f6fde; border-color: #2f6fde; color: white; }
button:disabled { opacity: 0.5; cursor: default; }
.sync-check button { margin-left: 12px; }
label.check { display: inline-flex; align-items: center; gap: 6px; margin: 4px 16px 4px 0; font-weight: normal; }
label.check input { width: auto; }
.error { color: #d33; }
.note {
    padding: 8px 10px;
    border-radius: 6px;
    background: color-mix(in srgb, #e9a400 15%, transparent);
}
ul { margin: 8px 0; padding-left: 20px; }
code { font-family: ui-monospace, monospace; font-size: 13px; }
.log { font-size: 13px; opacity: 0.85; }
.tabs { display: flex; gap: 4px; margin-bottom: 12px; border-bottom: 1px solid color-mix(in srgb, CanvasText 20%, transparent); }
.tabs button { border: none; border-radius: 6px 6px 0 0; background: none; border-bottom: 2px solid transparent; }
.tabs button[aria-selected="true"] { border-bottom-color: #2f6fde; font-weight: 600; }
details { margin: 8px 0; }
summary { cursor: pointer; }
`;
