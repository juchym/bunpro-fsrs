/** The stub note type: one card per bridged Bunpro review, never studied in Anki. */

export const STUB_FIELDS = [
    "ReviewId",
    "ReviewableType",
    "ReviewableId",
    "Name",
    "Link",
] as const;

export const STUB_TEMPLATE = {
    Name: "Stub",
    Front: `<div class="bp-name">{{Name}}</div>`,
    Back: `{{FrontSide}}
<hr id="answer">
<div class="bp-meta">{{ReviewableType}} {{ReviewableId}} · review {{ReviewId}}</div>
<a class="bp-link" href="{{Link}}">Open on Bunpro</a>`,
};

export const STUB_CSS = `.card {
    font-family: system-ui, sans-serif;
    font-size: 20px;
    text-align: center;
}
.bp-name {
    font-size: 36px;
}
.bp-meta {
    opacity: 0.6;
    font-size: 14px;
    margin-bottom: 0.5em;
}
`;

/** A miss is Again then the wrap-up's Good: exactly one step graduates the stub. */
/** Defaults for a new preset; the user may change them (the bridge doesn't depend on them). */
export const LEARN_STEP_MINUTES = 3;
export const RELEARN_STEP_MINUTES = 10;
