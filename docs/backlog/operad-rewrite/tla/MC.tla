---- MODULE MC ----
EXTENDS Tasks
MCTasks == {"a", "b"}
MCAfter == [t \in MCTasks |-> IF t = "b" THEN {"a"} ELSE {}]
MCQueue == [t \in MCTasks |-> "q"]
MCPreauth == [t \in MCTasks |-> t = "b"]
MCHolding == {"working", "checking", "merging"}
====
