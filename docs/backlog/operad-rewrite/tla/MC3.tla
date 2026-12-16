---- MODULE MC3 ----
EXTENDS Tasks
MCTasks == {"a", "b", "c"}
MCAfter == [t \in MCTasks |-> CASE t = "b" -> {"a"} [] t = "c" -> {"a", "b"} [] OTHER -> {}]
MCQueue == [t \in MCTasks |-> IF t = "c" THEN "q2" ELSE "q"]
MCPreauth == [t \in MCTasks |-> t # "a"]
MCHolding == {"working", "checking", "merging"}
====
