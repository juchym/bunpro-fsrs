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

5. **An item not due in Anki that is not being (re)learned is not due on Bunpro.**
   Reconcile by: (lowering and then) increasing its Bunpro stage.

6. **An item not due in Anki that is not being (re)learned is at the lowest Bunpro stage with an interval greater than or equal to its Anki interval (or Master if none).**
   Reconcile by: lowering and then increasing its Bunpro stage to such a stage.
