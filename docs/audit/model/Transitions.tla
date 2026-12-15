------------------------ MODULE Transitions ------------------------
EXTENDS Naturals, FiniteSets
CONSTANT Guarded
VARIABLES path, readers, done, owners, status
vars == <<path, readers, done, owners, status>>

Init == /\ path \in {"team", "delivery"}
        /\ readers = {}
        /\ done = {}
        /\ owners = {1,2}
        /\ status = 0

Read(i) == /\ i \notin (readers \cup done)
           /\ (IF path = "team" THEN Cardinality(owners) > 1 ELSE status < i)
           /\ readers' = readers \cup {i}
           /\ UNCHANGED <<path, done, owners, status>>

Write(i) == /\ i \in readers
            /\ readers' = readers \ {i}
            /\ done' = done \cup {i}
            /\ owners' = IF path = "team" /\ (~Guarded \/ Cardinality(owners)>1)
                          THEN owners \ {i} ELSE owners
            /\ status' = IF path = "delivery" /\ (~Guarded \/ status<i)
                          THEN i ELSE status
            /\ UNCHANGED path

ReadFirst == Read(1)
ReadSecond == Read(2)
WriteFirst == Write(1)
WriteSecond == Write(2)
Stop == /\ readers = {}
        /\ \A i \in {1,2}: ~ENABLED Read(i)
        /\ UNCHANGED vars
Next == ReadFirst \/ ReadSecond \/ WriteFirst \/ WriteSecond \/ Stop

KeepOwner == Cardinality(owners) >= 1
KeepOpen == path = "delivery" /\ 2 \in done => status = 2
KeepDelivery == path = "delivery" /\ 1 \in done => status >= 1
====================================================================
