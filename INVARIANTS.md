# Invariants

Checked for every bridged item at every sync. Anki decides the schedule; Bunpro follows.

1. **An item not new in Anki is in reviews on Bunpro.**
   Reconcile by: reporting and adding it to reviews. (`action_type: "add"`)

2. **An item new in Anki is not in reviews on Bunpro.**
   Reconcile by: reporting and removing the item from reviews. (`action_type: "remove"`)

3. **Every answer counted on Bunpro has reached Anki.**
   Reconcile by: sending the missing answers to Anki.

4. **An item due in Anki is due on Bunpro.**
   Reconcile by: (increasing and then) lowering its Bunpro stage.

5. **An item not due in Anki that is not being learned or relearned is not due on Bunpro.**
   Reconcile by: (lowering and then) increasing its Bunpro stage.

6a. (Later) **An item not due in Anki that is not being learned or relearned is at the lowest Bunpro stage at least as long as its Anki interval (or Master if none).**

6b. (Earlier) **An item not due in Anki that is not being learned or relearned is at the highest Bunpro stage no longer than its Anki interval.**
Reconcile by: lowering and then increasing its Bunpro stage to such a stage.
