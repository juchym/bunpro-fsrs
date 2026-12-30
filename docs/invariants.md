# Invariants

Anki decides the schedule; Bunpro follows. In order of importance:

1. **Answers:** every answer counted on Bunpro reaches Anki, due there or not, so FSRS knows when each item was reviewed. (3)
2. **Reviews:** Bunpro has the items due that Anki has due. (1, 2, 4, 5)
3. **Stages:** Bunpro's stages match Anki's intervals, in case the script isn't running. (6)

## The invariants

Checked for every bridged item at every sync.

1. **An item not new in Anki is in reviews on Bunpro.**
   Reconcile by: reporting and adding it to reviews. (`action_type: "add"`)

2. **An item new in Anki is not in reviews on Bunpro.**
   Reconcile by: reporting and removing the item from reviews. (`action_type: "remove"`)

3. **Every answer counted on Bunpro has reached Anki exactly once.**
   Reconcile by: sending the missing answers to Anki.

4. **An item due in Anki is due on Bunpro.**
   Reconcile by: (increasing and then) lowering its Bunpro stage.

5. **An item not due in Anki is not due on Bunpro, unless it is being learned or relearned in Anki or is in wrap-up on Bunpro.**
   Reconcile by: (lowering and then) increasing its Bunpro stage.

6a. (Later) **An item is at the lowest Bunpro stage at least as long as its Anki interval, up to SRS 12, or up to SRS 11 if due, unless it is being learned or relearned in Anki or is in wrap-up on Bunpro.**

6b. (Earlier) **An item is at the highest Bunpro stage no longer than its Anki interval, up to SRS 12, or up to SRS 11 if due, unless it is being learned or relearned in Anki or is in wrap-up on Bunpro.**
Reconcile by: lowering and then increasing its Bunpro stage to such a stage.
