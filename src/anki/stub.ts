/** The stub note type: one card per bridged Bunpro review, never studied in Anki. */

/**
 * The bridge's own state for the stub (versioned JSON): Bunpro's answer and
 * miss counts when the stub was last in step, and when its last answer from
 * this browser was captured, so answers given on another device or browser can
 * be brought into Anki and no answer is sent twice.
 */
export const STATE_FIELD = "BridgeState";

/** Fields of the stub note type (Link existing requires them all). */
export const STUB_FIELDS = [
    "ReviewId",
    "ReviewableType",
    "ReviewableId",
    "Name",
    "Link",
    STATE_FIELD,
] as const;

/** For a missing BridgeState field: decks made before 1.0 have it under an older name. */
export const UPGRADE_HINT =
    "If this deck was made before 1.0, see Upgrading in the README";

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
