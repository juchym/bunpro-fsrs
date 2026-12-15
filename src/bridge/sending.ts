/**
 * Never sending an answer to Anki twice. Anki can take an answer and the
 * script still not know (the reply is lost, the tab closes, the counts can't
 * be written), and Bunpro gives answers no ID to check by. So a send leaves a
 * marker in the queue's storage before the answer goes out (storage.ts `Sending`),
 * and deletes it once the send is settled. A marker found later is settled by
 * Anki's review log, whose rows say whether Anki took the answer.
 */
import { countReviewsSince, type Stub, writeCounts } from "@/anki/stubs";
import { deleteSending, loadSending } from "@/storage";

/**
 * Settles the stub's marker, if it has one: what an earlier send left
 * undone is done now. Run before anything else touches the stub; throws if
 * Anki can't say how far the send got, since nothing may be sent while that's
 * unknown. True if the send was for the waiting answer `answerKey`, and so
 * that answer has gone through.
 *
 * Any review-log row since the marker counts as taken, even one from studying
 * the stub in Anki: stubs aren't studied there.
 *
 * Known gap (accepted 2026-12-15): Anki moves a review-log ID on by 1 ms when
 * two rows share a millisecond, so a row can be stamped slightly after the
 * moment Anki took the answer. If the previous answer to the same card got such
 * a row, at or after the next send's marker time, recovery would count it for
 * that send and skip an answer. It needs two answers to one card within a few
 * milliseconds; not handled.
 */
export async function recoverSending(
    stub: Stub,
    answerKey?: string,
): Promise<boolean> {
    const marker = await loadSending(stub.cardId);
    // A newer script's state isn't ours to write counts into.
    if (!marker || stub.newer) return false;
    if ((await countReviewsSince(stub.cardId, marker.at)) === 0) {
        // The send never reached Anki: carry on as if it hadn't started.
        await deleteSending(stub.cardId);
        return false;
    }
    if (marker.counts) {
        await writeCounts(stub.noteId, marker.counts);
        stub.counts = marker.counts;
    }
    await deleteSending(stub.cardId);
    return marker.answerKey !== undefined && marker.answerKey === answerKey;
}
