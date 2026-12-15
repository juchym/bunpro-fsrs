/**
 * Never sending an answer to Anki twice. Anki can take an answer and the
 * script still not know (the reply is lost, the tab closes, the counts can't
 * be written), and Bunpro gives answers no ID to check by. So a send leaves a
 * marker in storage before the first answer goes out (storage.ts `Sending`),
 * and deletes it once the send is settled. A marker found later is settled by
 * Anki's review log, whose rows say how many of its answers Anki took.
 */
import {
    answerStub,
    countReviewsSince,
    type Stub,
    writeCounts,
} from "@/anki/stubs";
import { deleteSending, loadSending } from "@/storage";

/**
 * Gives the card these grades (Again = 1, Good = 3) in order; how many Anki
 * took. Stops at the first Anki refuses. Throws only if nothing was taken: with
 * some taken, the rest is told as refused, since what's taken can't be undone.
 * `onTaken` is called as soon as Anki has taken the first.
 */
export async function giveGrades(
    cardId: number,
    grades: readonly (1 | 3)[],
    onTaken?: () => void,
): Promise<number> {
    let taken = 0;
    for (const ease of grades) {
        let ok: boolean;
        try {
            ok = await answerStub(cardId, ease);
        } catch (error) {
            if (taken === 0) throw error;
            ok = false;
        }
        if (!ok) break;
        if (taken++ === 0) onTaken?.();
    }
    return taken;
}

/**
 * Settles the stub's marker, if it has one: what an earlier send left
 * undone is done now. Run before anything else touches the stub; throws if
 * Anki can't say how far the send got, since nothing may be sent while that's
 * unknown. True if the send was for the waiting answer `answerKey`, and so
 * that answer has gone through.
 *
 * Any review-log row since the marker counts as taken, even one from studying
 * the stub in Anki: stubs aren't studied there.
 */
export async function recoverSending(
    stub: Stub,
    answerKey?: string,
): Promise<boolean> {
    const marker = loadSending(stub.cardId);
    // A newer script's state isn't ours to write counts into.
    if (!marker || stub.newer) return false;
    const taken = Math.min(
        await countReviewsSince(stub.cardId, marker.at),
        marker.grades.length,
    );
    if (taken === 0) {
        // The send never reached Anki: carry on as if it hadn't started.
        deleteSending(stub.cardId);
        return false;
    }
    await giveGrades(stub.cardId, marker.grades.slice(taken));
    if (marker.counts) {
        await writeCounts(stub.noteId, marker.counts);
        stub.counts = marker.counts;
    }
    deleteSending(stub.cardId);
    return marker.answerKey !== undefined && marker.answerKey === answerKey;
}
