/** The stub note type: one card per bridged Bunpro review, never studied in Anki. */

/**
 * Bunpro's answer and miss counts when the stub was last in step, and when its
 * last answer from this browser was captured (JSON), so answers given on
 * another device or browser can be brought into Anki and no answer is sent
 * twice.
 */
export const COUNTS_FIELD = "BunproCounts";

/** Fields of the stub note type (Link existing requires them all). */
export const STUB_FIELDS = [
    "ReviewId",
    "ReviewableType",
    "ReviewableId",
    "Name",
    "Link",
    COUNTS_FIELD,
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

/** Defaults for a new preset; the user may change them (the bridge doesn't depend on them). */
export const LEARN_STEP_MINUTES = 3;
export const RELEARN_STEP_MINUTES = 10;
