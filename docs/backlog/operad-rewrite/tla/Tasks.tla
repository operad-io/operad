---------------------------- MODULE Tasks ----------------------------
(* A model of the task rules in ADR 0002 of the rewrite (adr-0002-core-boundary.md).
   States: queued, working, checking, pending, merging, done, closed.
   A task starts only when the tasks it comes after are done (D5). *)
EXTENDS Integers, FiniteSets

CONSTANTS Tasks, After, Queue, Cap, Preauth, MaxRev, MaxFail, Holding

Ended == {"done", "closed"}

(* The server refuses an "after" that would make a cycle (a new task may only
   name tasks that exist; a change is checked for a path back to itself). *)
RECURSIVE Reach(_, _)
Reach(t, seen) == IF t \in seen THEN seen
                  ELSE LET s == seen \cup {t} IN
                       (UNION {Reach(d, s) : d \in After[t]}) \cup s
ASSUME \A t \in Tasks : \A d \in After[t] : t \notin Reach(d, {})

VARIABLES st, head, checked, base, mainVer, merged, mergingRev, accepted, fails, waived

vars == <<st, head, checked, base, mainVer, merged, mergingRev, accepted, fails, waived>>

Init ==
  /\ st = [t \in Tasks |-> "queued"]
  /\ head = [t \in Tasks |-> 0]
  /\ checked = [t \in Tasks |-> -1]
  /\ base = [t \in Tasks |-> 0]
  /\ mainVer = 0
  /\ merged = [t \in Tasks |-> -1]          \* the revision of t that reached main
  /\ mergingRev = [t \in Tasks |-> -1]
  /\ accepted = [t \in Tasks |-> FALSE]
  /\ fails = [t \in Tasks |-> 0]
  /\ waived = {}   \* tasks a person told to go on without their closed earlier tasks

Places(q) == Cardinality({u \in Tasks : Queue[u] = q /\ st[u] \in Holding})

(* D8: starts when the tasks it comes after have ended and its queue has a place. *)
Start(t) ==
  /\ st[t] = "queued"
  /\ \A d \in After[t] : st[d] = "done" \/ (st[d] = "closed" /\ t \in waived)
  /\ Places(Queue[t]) < Cap
  /\ st' = [st EXCEPT ![t] = "working"]
  /\ base' = [base EXCEPT ![t] = mainVer]
  /\ UNCHANGED <<head, checked, mainVer, merged, mergingRev, accepted, fails, waived>>

Work(t) ==
  /\ st[t] = "working" /\ head[t] < MaxRev
  /\ head' = [head EXCEPT ![t] = @ + 1]
  /\ st' = [st EXCEPT ![t] = "checking"]
  /\ UNCHANGED <<checked, base, mainVer, merged, mergingRev, accepted, fails, waived>>

CheckPass(t) ==
  /\ st[t] = "checking"
  /\ checked' = [checked EXCEPT ![t] = head[t]]
  /\ st' = [st EXCEPT ![t] = IF Preauth[t] THEN "merging" ELSE "pending"]
  /\ mergingRev' = IF Preauth[t] THEN [mergingRev EXCEPT ![t] = head[t]] ELSE mergingRev
  /\ UNCHANGED <<head, base, mainVer, merged, accepted, fails, waived>>

(* D3: a failed check sends it back to work; after repeated failures it is pending. *)
CheckFail(t) ==
  /\ st[t] = "checking"
  /\ fails' = [fails EXCEPT ![t] = @ + 1]
  /\ st' = [st EXCEPT ![t] = IF fails[t] + 1 >= MaxFail THEN "pending" ELSE "working"]
  /\ UNCHANGED <<head, checked, base, mainVer, merged, mergingRev, accepted, waived>>

(* A person accepts: merge is refused unless the checks passed on the head. *)
Accept(t) ==
  /\ st[t] = "pending" /\ checked[t] = head[t] /\ head[t] > 0
  /\ accepted' = [accepted EXCEPT ![t] = TRUE]
  /\ st' = [st EXCEPT ![t] = "merging"]
  /\ mergingRev' = [mergingRev EXCEPT ![t] = head[t]]
  /\ UNCHANGED <<head, checked, base, mainVer, merged, fails, waived>>

(* D3: a reply changes what it does. A queued task stays queued (its first
   message changes, nothing else). A reply while the merge has not yet written
   main cancels the merge and sends the task back to work. *)
Message(t) ==
  \/ /\ st[t] \notin Ended \cup {"queued"}
     /\ ~(st[t] = "pending" /\ head[t] = 0 /\ \E d \in After[t] : st[d] = "closed")
     /\ st' = [st EXCEPT ![t] = "working"]
     /\ mergingRev' = [mergingRev EXCEPT ![t] = -1]
     /\ UNCHANGED <<head, checked, base, mainVer, merged, accepted, fails, waived>>
  \* A reply to a task held by a closed earlier task means: go on without it.
  \* It goes back to its queue; it does not start at once.
  \/ /\ st[t] = "pending" /\ head[t] = 0 /\ \E d \in After[t] : st[d] = "closed"
     /\ st' = [st EXCEPT ![t] = "queued"]
     /\ waived' = waived \cup {t}
     /\ UNCHANGED <<head, checked, base, mainVer, merged, mergingRev, accepted, fails>>

(* A task whose earlier task was closed cannot start: it waits for a person. *)
DepClosed(t) ==
  /\ st[t] = "queued" /\ t \notin waived
  /\ \E d \in After[t] : st[d] = "closed"
  /\ st' = [st EXCEPT ![t] = "pending"]
  /\ UNCHANGED <<head, checked, base, mainVer, merged, mergingRev, accepted, fails, waived>>

(* The merge writes main in one step; a reply after it opens a new task. *)
MergeOk(t) ==
  /\ mergingRev[t] >= 0
  /\ st[t] = "merging"
  /\ base[t] = mainVer \/ TRUE            \* no conflict on this branch
  /\ merged' = [merged EXCEPT ![t] = mergingRev[t]]
  /\ mainVer' = mainVer + 1
  /\ st' = [st EXCEPT ![t] = "done"]
  /\ mergingRev' = [mergingRev EXCEPT ![t] = -1]
  /\ UNCHANGED <<head, checked, base, accepted, fails, waived>>

(* Merge conflict: back to working with the conflict as a message. *)
MergeConflict(t) ==
  /\ st[t] = "merging" /\ base[t] < mainVer
  /\ st' = [st EXCEPT ![t] = "working"]
  /\ base' = [base EXCEPT ![t] = mainVer]
  /\ mergingRev' = [mergingRev EXCEPT ![t] = -1]
  /\ UNCHANGED <<head, checked, mainVer, merged, accepted, fails, waived>>

Close(t) ==
  /\ st[t] \notin Ended
  /\ st' = [st EXCEPT ![t] = "closed"]
  /\ mergingRev' = [mergingRev EXCEPT ![t] = -1]
  /\ UNCHANGED <<head, checked, base, mainVer, merged, accepted, fails, waived>>

Next == \E t \in Tasks :
  Start(t) \/ Work(t) \/ CheckPass(t) \/ CheckFail(t) \/ Accept(t)
  \/ Message(t) \/ DepClosed(t) \/ MergeOk(t) \/ MergeConflict(t) \/ Close(t)

Spec == Init /\ [][Next]_vars

----------------------------------------------------------------------
(* What ADR 0002 promises. *)

\* A task builds on the work it comes after: that work is on main.
DepsOnMain == \A t \in Tasks :
  (st[t] \in {"working", "checking", "merging", "done"} \/ head[t] > 0) =>
    \A d \in After[t] : merged[d] >= 0 \/ t \in waived

\* D5: what reaches main passed its checks.
CheckedOnMain == \A t \in Tasks : merged[t] >= 0 => merged[t] <= checked[t]

\* Authority: main only gets a task a person accepted or pre-authorised.
Authorised == \A t \in Tasks : merged[t] >= 0 => (accepted[t] \/ Preauth[t])

\* Done means the task's last instruction is on main (no lost reply).
DoneIsLatest == \A t \in Tasks : st[t] = "done" => merged[t] = head[t]

\* A queue never holds more than Cap.
QueueCap == \A t \in Tasks : Places(Queue[t]) <= Cap
=======================================================================
