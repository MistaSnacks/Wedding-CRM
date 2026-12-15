window.CANVAS = {
 "title": "Guest CRM",
 "subtitle": "Changes since 769ec8e  /  14 Dec 2026",
 "verified": "This map describes the code in this release. Each entry identifies the source for a check or write. The release requires migrations through 0031.",
 "kinds": {
  "screen": {
   "label": "Screen",
   "short": "Screen",
   "fabric": "cream",
   "pill": "tan"
  },
  "check": {
   "label": "Decision",
   "short": "Decision",
   "fabric": "mustard",
   "pill": "mustard"
  },
  "code": {
   "label": "Server",
   "short": "Server",
   "fabric": "denim",
   "pill": "denim"
  },
  "data": {
   "label": "Database",
   "short": "Database",
   "fabric": "olive",
   "pill": "olive"
  },
  "service": {
   "label": "External service",
   "short": "External service",
   "fabric": "terracotta",
   "pill": "terracotta"
  }
 },
 "statuses": {
  "local": {
   "label": "Release code"
  }
 },
 "zones": [
  {
   "id": "entry",
   "title": "Guest entry",
   "eyebrow": "Flow 01",
   "cols": 2,
   "ground": "cream",
   "intro": "A guest searches by name or email. A private link skips the search."
  },
  {
   "id": "reply",
   "title": "Guest replies",
   "eyebrow": "Flow 02",
   "cols": 2,
   "ground": "board",
   "intro": "The guest can go back and change the draft. Only Send changes the saved replies."
  },
  {
   "id": "mail",
   "title": "Email",
   "eyebrow": "Flow 03",
   "cols": 2,
   "ground": "cream",
   "intro": "A signed review fixes the recipients and message. The provider reports acceptance and delivery separately."
  },
  {
   "id": "import",
   "title": "File import",
   "eyebrow": "Flow 04",
   "cols": 2,
   "ground": "board",
   "intro": "An editor reviews the source rows before the database accepts a batch."
  },
  {
   "id": "sheet",
   "title": "Sheet review",
   "eyebrow": "Flow 05",
   "cols": 2,
   "ground": "cream",
   "intro": "The automatic path uses identity. A person decides an ambiguous match."
  },
  {
   "id": "events",
   "title": "Event access",
   "eyebrow": "Flow 06",
   "cols": 2,
   "ground": "board",
   "intro": "The event sets a default. The invitation records the actual decision for each household."
  },
  {
   "id": "team",
   "title": "Team access",
   "eyebrow": "Flow 07",
   "cols": 2,
   "ground": "cream",
   "intro": "The server checks the role and the wedding for each protected request."
  },
  {
   "id": "seats",
   "title": "Seating",
   "eyebrow": "Flow 08",
   "cols": 2,
   "ground": "board",
   "intro": "The chart can remain private until an editor publishes it."
  },
  {
   "id": "reports",
   "title": "Outputs",
   "eyebrow": "Flow 09",
   "cols": 2,
   "ground": "cream",
   "intro": "Guest totals and event meals use different units."
  },
  {
   "id": "budget",
   "title": "Budget",
   "eyebrow": "Flow 10",
   "cols": 2,
   "ground": "board",
   "intro": "The plan, contract and paid amounts represent different facts."
  },
  {
   "id": "vendor",
   "title": "Vendors",
   "eyebrow": "Flow 11",
   "cols": 2,
   "ground": "cream",
   "intro": "Vendor records link tasks, costs and documents."
  },
  {
   "id": "release",
   "title": "Release",
   "eyebrow": "Flow 12",
   "cols": 2,
   "ground": "board",
   "intro": "The schema must support each application write before the new build goes live."
  }
 ],
 "rows": [
  [
   "entry",
   "reply",
   "mail"
  ],
  [
   "import",
   "sheet",
   "events"
  ],
  [
   "team",
   "seats",
   "reports"
  ],
  [
   "budget",
   "vendor",
   "release"
  ]
 ],
 "steps": [
  {
   "id": "lookup",
   "kind": "screen",
   "zone": "entry",
   "title": "Find the party",
   "sub": "Search > choice",
   "status": "local",
   "what": "The server matches a full name or email against active households. The card shows the group and first names.",
   "files": [
    {
     "p": "app/(guest)/rsvp/actions.ts",
     "l": "35"
    }
   ],
   "fails": "An empty result lets the guest try again.",
   "issues": [
    "A name match alone does not establish identity. Anyone who knows the details may see a household."
   ],
   "links": [
    "choose"
   ],
   "reads": [
    "limit"
   ]
  },
  {
   "id": "choose",
   "kind": "code",
   "zone": "entry",
   "title": "Confirm the party",
   "sub": "Choice > private link",
   "status": "local",
   "what": "The server checks the selected [[household]], sets a session and opens its private link.",
   "files": [
    {
     "p": "app/(guest)/rsvp/actions.ts",
     "l": "64"
    }
   ],
   "fails": "The server rejects an absent household.",
   "issues": [
    "The public route uses one configured wedding. Keep links private."
   ],
   "links": [
    "load"
   ]
  },
  {
   "id": "load",
   "kind": "check",
   "zone": "entry",
   "title": "Check the roster",
   "sub": "Open or unavailable",
   "status": "local",
   "what": "The page needs an active household, at least one [[guest]] and an event that accepts replies.",
   "files": [
    {
     "p": "lib/data/rsvp.ts",
     "l": "26"
    }
   ],
   "fails": "A read failure offers another attempt. A missing roster shows help. A closed deadline stops edits.",
   "issues": [
    "An existing empty household still needs verified guest names."
   ],
   "links": [
    "answer",
    "repair"
   ],
   "reads": [
    "invites"
   ]
  },
  {
   "id": "repair",
   "kind": "screen",
   "zone": "entry",
   "title": "Repair a roster",
   "sub": "Missing guests > active",
   "status": "local",
   "what": "An editor opens Missing guests. The editor checks each name against the invitation and adds the person.",
   "files": [
    {
     "p": "app/admin/(dashboard)/guests/[householdId]/page.tsx",
     "l": "52"
    }
   ],
   "fails": "The database rejects a change that removes the last guest from an active household.",
   "links": [
    "load"
   ],
   "writes": [
    "roster"
   ]
  },
  {
   "id": "answer",
   "kind": "screen",
   "zone": "reply",
   "title": "Choose Yes or No",
   "sub": "Guests > optional meals",
   "status": "local",
   "what": "Each [[guest]] needs one [[reply]] per invited event. A new plus-one stays in the draft.",
   "files": [
    {
     "p": "components/guest/RsvpFlow.tsx",
     "l": "130"
    }
   ],
   "fails": "A missing answer keeps the guest on the current step.",
   "links": [
    "menu"
   ]
  },
  {
   "id": "menu",
   "kind": "check",
   "zone": "reply",
   "title": "Check each meal",
   "sub": "Meals > questions > review",
   "status": "local",
   "what": "The form skips unnecessary steps. It checks the event, age and menu for each Yes. A saved eligible dish can survive retirement.",
   "files": [
    {
     "p": "lib/domain/rsvp-flow.ts",
     "l": "23"
    }
   ],
   "fails": "The form identifies an incomplete choice before it permits Send.",
   "links": [
    "review"
   ]
  },
  {
   "id": "review",
   "kind": "screen",
   "zone": "reply",
   "title": "Review the group",
   "sub": "Back or Send",
   "status": "local",
   "what": "Back returns to the last applicable step. Send submits the group once. The form blocks edits until the request returns.",
   "files": [
    {
     "p": "components/guest/RsvpFlow.tsx",
     "l": "248"
    }
   ],
   "fails": "A failed request keeps the choices. A stale [[revision]] requires a reload.",
   "issues": [
    "A refresh discards an unsent draft. The page warns the guest."
   ],
   "links": [
    "answer"
   ],
   "writes": [
    "commit"
   ]
  },
  {
   "id": "commit",
   "kind": "data",
   "zone": "reply",
   "title": "Save all replies",
   "sub": "Pending > started or final",
   "status": "local",
   "what": "The database checks the [[revision]]. It accepts an identical [[retry]] without a second write. All No means declined. Complete replies with a Yes mean completed.",
   "files": [
    {
     "p": "supabase/migrations/0030_rsvp_revision.sql",
     "l": "47"
    }
   ],
   "fails": "The database rejects a stale write. An incomplete admin edit can leave the status at started.",
   "links": [
    "confirm"
   ],
   "writes": [
    "totals"
   ]
  },
  {
   "id": "audience",
   "kind": "check",
   "zone": "mail",
   "title": "Check the audience",
   "sub": "Eligible or skipped",
   "status": "local",
   "what": "A [[campaign]] needs an address, a roster and an enabled invitation. A [[suppression]] excludes the address.",
   "files": [
    {
     "p": "supabase/migrations/0031_campaign_delivery.sql",
     "l": "2"
    }
   ],
   "fails": "The reminder query omits a recent reminder. A change to the signed review blocks Send.",
   "links": [
    "queue"
   ],
   "reads": [
    "roster",
    "invites"
   ]
  },
  {
   "id": "queue",
   "kind": "data",
   "zone": "mail",
   "title": "Register recipients",
   "sub": "Review > queued",
   "status": "local",
   "what": "One [[transaction]] records the campaign and recipients. The review ID identifies the send. A manual record goes directly to sent.",
   "files": [
    {
     "p": "supabase/migrations/0031_campaign_delivery.sql",
     "l": "31"
    }
   ],
   "fails": "A second submit with the same ID cannot start a second campaign.",
   "links": [
    "dispatch"
   ]
  },
  {
   "id": "dispatch",
   "kind": "service",
   "zone": "mail",
   "title": "Submit each email",
   "sub": "Queued > sent or failed",
   "status": "local",
   "what": "The app sends each email and records the provider ID. A callback can arrive first. The database stores it for the same ID.",
   "files": [
    {
     "p": "app/admin/(dashboard)/comms/actions.ts",
     "l": "130"
    }
   ],
   "fails": "A provider error counts as a failure.",
   "issues": [
    "A timeout after acceptance can leave an uncertain recipient and a partial campaign. Check provider records before a new send."
   ],
   "links": [
    "receipt"
   ]
  },
  {
   "id": "receipt",
   "kind": "data",
   "zone": "mail",
   "title": "Apply the receipt",
   "sub": "Sent > delivered > opened",
   "status": "local",
   "what": "The server verifies the callback. The database ignores duplicate IDs and older states. A bounce or complaint suppresses the address.",
   "files": [
    {
     "p": "supabase/migrations/0031_campaign_delivery.sql",
     "l": "67"
    }
   ],
   "fails": "A missing secret or a database failure returns a retryable error.",
   "links": [
    "audience"
   ]
  },
  {
   "id": "parse",
   "kind": "code",
   "zone": "import",
   "title": "Read the file",
   "sub": "Rows > households",
   "status": "local",
   "what": "The validator groups guests, collects tags and checks exclusions and available seats. It reports invalid rows.",
   "files": [
    {
     "p": "lib/csv/validate.ts",
     "l": "13"
    }
   ],
   "fails": "An invalid row needs review. The editor can keep valid rows.",
   "links": [
    "validate"
   ]
  },
  {
   "id": "validate",
   "kind": "check",
   "zone": "import",
   "title": "Check the review",
   "sub": "Draft > validated",
   "status": "local",
   "what": "The server checks the import against the current events and menu. The [[fingerprint]] identifies this batch.",
   "files": [
    {
     "p": "app/admin/(dashboard)/imports/actions.ts",
     "l": "15"
    }
   ],
   "fails": "A change to the reviewed data requires a new review.",
   "links": [
    "batch"
   ]
  },
  {
   "id": "batch",
   "kind": "data",
   "zone": "import",
   "title": "Commit the batch",
   "sub": "Validated > committed",
   "status": "local",
   "what": "A single [[transaction]] creates each household, its invitations and its guests. The guest trigger creates the initial replies.",
   "files": [
    {
     "p": "supabase/migrations/0028_import_invariants.sql",
     "l": "4"
    }
   ],
   "fails": "An invalid household rolls back the batch. The caller checks for a previous commit after an error.",
   "issues": [
    "The menu can change between the server check and the database write."
   ],
   "links": [
    "roster"
   ],
   "writes": [
    "invites"
   ]
  },
  {
   "id": "roster",
   "kind": "data",
   "zone": "import",
   "title": "Keep a guest",
   "sub": "Active or archived",
   "status": "local",
   "what": "The database checks each affected [[household]] at commit. A transfer can move the last person only if the old group closes.",
   "files": [
    {
     "p": "supabase/migrations/0027_atomic_transitions.sql",
     "l": "3"
    }
   ],
   "fails": "An empty active roster fails. Existing empty records still need repair.",
   "links": [
    "load"
   ]
  },
  {
   "id": "fetch",
   "kind": "service",
   "zone": "sheet",
   "title": "Read the sheet",
   "sub": "New or changed rows",
   "status": "local",
   "what": "The scheduled job and manual sync use the same sheet. An editor can only sync the configured wedding.",
   "files": [
    {
     "p": "lib/sync/run.ts",
     "l": "78"
    }
   ],
   "fails": "The job refuses an unexpected empty sheet or conflicting versions of a row.",
   "issues": [
    "Overlapping fetches can arrive out of order. A changed row returns to review."
   ],
   "links": [
    "identity"
   ]
  },
  {
   "id": "identity",
   "kind": "check",
   "zone": "sheet",
   "title": "Find one contact",
   "sub": "Unique or ambiguous",
   "status": "local",
   "what": "An email index identifies a single household. Fuzzy name comparisons only help the reviewer.",
   "files": [
    {
     "p": "lib/sync/match.ts",
     "l": "198"
    }
   ],
   "fails": "A shared address cannot select a household automatically.",
   "links": [
    "merge"
   ]
  },
  {
   "id": "merge",
   "kind": "data",
   "zone": "sheet",
   "title": "Apply a decision",
   "sub": "Pending > matched, created or ignored",
   "status": "local",
   "what": "The database checks the raw row and saved version. A match updates the fields and records their previous values. An explicit opt-out changes pending replies.",
   "files": [
    {
     "p": "supabase/migrations/0027_atomic_transitions.sql",
     "l": "93"
    }
   ],
   "fails": "The update stops if the household changed. A new household needs a guest.",
   "links": [
    "undo"
   ],
   "writes": [
    "roster"
   ]
  },
  {
   "id": "undo",
   "kind": "check",
   "zone": "sheet",
   "title": "Undo a match",
   "sub": "Matched > pending",
   "status": "local",
   "what": "Undo restores the recorded values only if the current values still match. The automatic path skips a row after undo.",
   "files": [
    {
     "p": "supabase/migrations/0027_atomic_transitions.sql",
     "l": "116"
    }
   ],
   "fails": "A newer reply prevents undo. An editor must remove a created household separately.",
   "links": [
    "merge"
   ]
  },
  {
   "id": "scope",
   "kind": "code",
   "zone": "events",
   "title": "Choose a default",
   "sub": "All or selected",
   "status": "local",
   "what": "An edit checks the event revision. A switch to all adds absent households. A switch to selected keeps current invitations for review.",
   "files": [
    {
     "p": "supabase/migrations/0029_event_scope.sql",
     "l": "17"
    }
   ],
   "fails": "An old form cannot replace a newer event edit.",
   "links": [
    "invites"
   ]
  },
  {
   "id": "invites",
   "kind": "data",
   "zone": "events",
   "title": "Edit invitations",
   "sub": "Invited or excluded",
   "status": "local",
   "what": "An editor adds or removes specific households. The server submits only those changes in one [[transaction]].",
   "files": [
    {
     "p": "lib/data/events.ts",
     "l": "162"
    }
   ],
   "fails": "A removed invitation hides its old replies from live counts.",
   "links": [
    "load"
   ],
   "writes": [
    "totals"
   ]
  },
  {
   "id": "reorder",
   "kind": "code",
   "zone": "events",
   "title": "Set event order",
   "sub": "Old order > new order",
   "status": "local",
   "what": "One database call sets the list order. It cannot leave a partially reordered list.",
   "files": [
    {
     "p": "lib/data/events.ts",
     "l": "136"
    }
   ],
   "fails": "A failed call leaves the previous order.",
   "issues": [
    "Two different orders can still replace each other."
   ],
   "links": [
    "delete"
   ]
  },
  {
   "id": "delete",
   "kind": "check",
   "zone": "events",
   "title": "Confirm removal",
   "sub": "Review > remove",
   "status": "local",
   "what": "The editor reviews related records. The database checks the typed name and the confirmed impact before removal.",
   "files": [
    {
     "p": "lib/data/events.ts",
     "l": "124"
    }
   ],
   "fails": "A changed count requires another review.",
   "issues": [
    "An equal count can hide a change in which related rows will disappear."
   ]
  },
  {
   "id": "role",
   "kind": "check",
   "zone": "team",
   "title": "Read membership",
   "sub": "Signed out or member",
   "status": "local",
   "what": "The server derives the wedding [[scope]] from membership. A viewer can read reports. An editor can change plans.",
   "files": [
    {
     "p": "lib/admin-auth.ts",
     "l": "50"
    }
   ],
   "fails": "A protected request without access stops or redirects.",
   "links": [
    "invite"
   ]
  },
  {
   "id": "invite",
   "kind": "service",
   "zone": "team",
   "title": "Invite a member",
   "sub": "Absent > member",
   "status": "local",
   "what": "An owner invites an account or selects an existing one. The database then records the role.",
   "files": [
    {
     "p": "lib/data/members.ts",
     "l": "57"
    }
   ],
   "fails": "A failed role change can follow a successful invitation email.",
   "issues": [
    "Account creation and membership use different systems."
   ],
   "links": [
    "owner"
   ]
  },
  {
   "id": "owner",
   "kind": "data",
   "zone": "team",
   "title": "Keep one owner",
   "sub": "Owner, editor or viewer",
   "status": "local",
   "what": "The database locks the wedding before it checks the actor and counts owners. It refuses a final demotion.",
   "files": [
    {
     "p": "supabase/migrations/0015_security_rsvp.sql",
     "l": "62"
    }
   ],
   "fails": "A former owner cannot complete a second change.",
   "links": [
    "remove"
   ]
  },
  {
   "id": "remove",
   "kind": "code",
   "zone": "team",
   "title": "Remove access",
   "sub": "Member > absent",
   "status": "local",
   "what": "The database rejects self-removal. A stale role edit cannot recreate a removed member.",
   "files": [
    {
     "p": "supabase/migrations/0027_atomic_transitions.sql",
     "l": "75"
    }
   ],
   "fails": "An owner must invite the person again to restore access.",
   "links": [
    "role"
   ]
  },
  {
   "id": "table",
   "kind": "screen",
   "zone": "seats",
   "title": "Choose a table",
   "sub": "Private chart",
   "status": "local",
   "what": "The editor sets the table capacity and location for one event.",
   "files": [
    {
     "p": "lib/data/seating.ts",
     "l": "79"
    }
   ],
   "fails": "The server checks the event and wedding.",
   "issues": [
    "A later drag can overwrite another position."
   ],
   "links": [
    "assign"
   ]
  },
  {
   "id": "assign",
   "kind": "data",
   "zone": "seats",
   "title": "Seat the group",
   "sub": "Unassigned > assigned",
   "status": "local",
   "what": "The database checks capacity and writes the whole group together. Each person has at most one seat per event.",
   "files": [
    {
     "p": "supabase/migrations/0018_readiness_operations.sql",
     "l": "66"
    }
   ],
   "fails": "A failed assignment rolls back earlier changes in the group.",
   "links": [
    "publish"
   ]
  },
  {
   "id": "publish",
   "kind": "check",
   "zone": "seats",
   "title": "Publish the chart",
   "sub": "Private > public",
   "status": "local",
   "what": "The database checks capacity and current invitations. Each seat needs a Yes from an active guest.",
   "files": [
    {
     "p": "supabase/migrations/0018_readiness_operations.sql",
     "l": "117"
    }
   ],
   "fails": "An invalid seat stops publication. An editor can unpublish the chart.",
   "links": [
    "mates"
   ],
   "reads": [
    "commit"
   ]
  },
  {
   "id": "mates",
   "kind": "data",
   "zone": "seats",
   "title": "Show tablemates",
   "sub": "Public and eligible",
   "status": "local",
   "what": "The query checks both the guest and each tablemate against current replies. It hides former attendees.",
   "files": [
    {
     "p": "supabase/migrations/0018_readiness_operations.sql",
     "l": "144"
    }
   ],
   "fails": "A private chart or an inactive invitation returns no table.",
   "issues": [
    "The public page shows only the first applicable assignment for its chosen event."
   ]
  },
  {
   "id": "totals",
   "kind": "code",
   "zone": "reports",
   "title": "Count the guests",
   "sub": "Pending, attending or declined",
   "status": "local",
   "what": "The dashboard counts each active guest against live invitations. One Yes means attending. A No and a pending reply leave the guest pending.",
   "files": [
    {
     "p": "lib/data/metrics.ts",
     "l": "24"
    }
   ],
   "fails": "A failed query cannot supply a reliable count.",
   "links": [
    "export"
   ]
  },
  {
   "id": "export",
   "kind": "code",
   "zone": "reports",
   "title": "Build a report",
   "sub": "Selection > download",
   "status": "local",
   "what": "The export joins a guest to an event before it selects the meal or table. Each accepted event can produce a separate row.",
   "files": [
    {
     "p": "lib/reports/guest.ts",
     "l": "9"
    }
   ],
   "fails": "A failed page stops the export.",
   "issues": [
    "Separate pages can see different commits during an edit."
   ],
   "links": [
    "estimate"
   ]
  },
  {
   "id": "estimate",
   "kind": "check",
   "zone": "reports",
   "title": "Count each dish",
   "sub": "Replies > unique guests",
   "status": "local",
   "what": "The dashboard counts a guest once per dish across events. The caterer export keeps each accepted guest and event separate.",
   "files": [
    {
     "p": "lib/data/metrics.ts",
     "l": "9"
    }
   ],
   "fails": "A missing choice needs review.",
   "links": [
    "totals"
   ]
  },
  {
   "id": "confirm",
   "kind": "service",
   "zone": "reports",
   "title": "Confirm a reply",
   "sub": "Saved > email attempt",
   "status": "local",
   "what": "The action checks the current address and [[suppression]] after the commit. A replay does not request a second confirmation.",
   "files": [
    {
     "p": "app/(guest)/rsvp/h/[token]/actions.ts",
     "l": "34"
    }
   ],
   "fails": "A failed confirmation leaves the saved replies intact.",
   "issues": [
    "There is no durable retry for a missing confirmation."
   ]
  },
  {
   "id": "allocate",
   "kind": "data",
   "zone": "budget",
   "title": "Set the budget",
   "sub": "Proposed > allocated",
   "status": "local",
   "what": "The database compares the reviewed ceiling and category values. It saves the total and all targets together.",
   "files": [
    {
     "p": "supabase/migrations/0027_atomic_transitions.sql",
     "l": "44"
    }
   ],
   "fails": "The transaction rejects stale categories or a sum that differs from the total.",
   "links": [
    "price"
   ]
  },
  {
   "id": "price",
   "kind": "code",
   "zone": "budget",
   "title": "Choose a price",
   "sub": "Estimate > quote > contract",
   "status": "local",
   "what": "The rollup uses the most specific available cost. A missing price differs from zero.",
   "files": [
    {
     "p": "lib/data/budget-rules.ts",
     "l": "840"
    }
   ],
   "fails": "A missing cost leaves part of the forecast unknown.",
   "links": [
    "split"
   ]
  },
  {
   "id": "split",
   "kind": "data",
   "zone": "budget",
   "title": "Split a contract",
   "sub": "Deposit and balance",
   "status": "local",
   "what": "One [[transaction]] records the contract and both payments. An identical retry leaves two payments.",
   "files": [
    {
     "p": "supabase/migrations/0027_atomic_transitions.sql",
     "l": "25"
    }
   ],
   "fails": "A changed schedule or a later contract edit prevents an exact retry.",
   "links": [
    "paid"
   ]
  },
  {
   "id": "paid",
   "kind": "code",
   "zone": "budget",
   "title": "Record a payment",
   "sub": "Due or paid",
   "status": "local",
   "what": "The payment record stores a paid flag and a date. The totals use the paid amounts.",
   "files": [
    {
     "p": "lib/data/budget.ts",
     "l": "960"
    }
   ],
   "fails": "An invalid payment update fails.",
   "issues": [
    "Two payment forms can still overwrite the same field."
   ]
  },
  {
   "id": "vendorState",
   "kind": "code",
   "zone": "vendor",
   "title": "Track a vendor",
   "sub": "Research to completion",
   "status": "local",
   "what": "The list orders research, contact, quote, booking and completion. An editor can mark a vendor as passed.",
   "files": [
    {
     "p": "lib/data/vendor-rules.ts",
     "l": "19"
    }
   ],
   "issues": [
    "The display order does not enforce a strict sequence of transitions."
   ],
   "links": [
    "task",
    "upload"
   ]
  },
  {
   "id": "task",
   "kind": "code",
   "zone": "vendor",
   "title": "Update a task",
   "sub": "Open or complete",
   "status": "local",
   "what": "An operation ID identifies a new task. The editor can complete it or open it again.",
   "files": [
    {
     "p": "app/admin/(dashboard)/vendors/actions.ts",
     "l": "79"
    }
   ],
   "fails": "A changed payload cannot reuse a creation ID.",
   "issues": [
    "A stale toggle can reverse a newer edit."
   ]
  },
  {
   "id": "upload",
   "kind": "service",
   "zone": "vendor",
   "title": "Store a document",
   "sub": "Upload > metadata",
   "status": "local",
   "what": "The server checks the file and writes the object. It then records metadata. A download uses a short-lived link.",
   "files": [
    {
     "p": "app/admin/(dashboard)/vendors/documents/route.ts",
     "l": "30"
    }
   ],
   "fails": "A failed metadata insert triggers a cleanup attempt.",
   "issues": [
    "A failed cleanup can leave a file with no record."
   ],
   "links": [
    "discard"
   ]
  },
  {
   "id": "discard",
   "kind": "service",
   "zone": "vendor",
   "title": "Remove a document",
   "sub": "File > metadata removal",
   "status": "local",
   "what": "The server removes the stored file before it deletes the database row.",
   "files": [
    {
     "p": "app/admin/(dashboard)/vendors/documents/route.ts",
     "l": "53"
    }
   ],
   "fails": "A storage error leaves the row intact.",
   "issues": [
    "If the second write fails, the row points to a missing file."
   ]
  },
  {
   "id": "tests",
   "kind": "code",
   "zone": "release",
   "title": "Run the checks",
   "sub": "Install > test > build",
   "status": "local",
   "what": "The checks use a locked install, generated cases and a local PostgreSQL database. The build checks the application types.",
   "files": [
    {
     "p": ".github/workflows/check.yml",
     "l": "21"
    }
   ],
   "fails": "A failing check needs review before release.",
   "links": [
    "migrate"
   ]
  },
  {
   "id": "migrate",
   "kind": "data",
   "zone": "release",
   "title": "Compare migrations",
   "sub": "History > verified schema",
   "status": "local",
   "what": "Eight older migration files came from the release branch. The local test database applies migrations in filename order.",
   "files": [
    {
     "p": "lib/testing/database.ts",
     "l": "20"
    }
   ],
   "fails": "Compare the hosted history before any rollout.",
   "issues": [
    "A matching function name cannot establish the installed definition."
   ],
   "links": [
    "limit"
   ]
  },
  {
   "id": "limit",
   "kind": "service",
   "zone": "release",
   "title": "Limit requests",
   "sub": "Allowed or blocked",
   "status": "local",
   "what": "Production uses the configured Redis store or a shared PostgreSQL counter. Local development can use bounded memory.",
   "files": [
    {
     "p": "lib/limiter.ts",
     "l": "22"
    }
   ],
   "fails": "An unavailable shared store blocks the protected request.",
   "links": [
    "lookup"
   ]
  },
  {
   "id": "model",
   "kind": "check",
   "zone": "release",
   "title": "Check two races",
   "sub": "Before and after",
   "status": "local",
   "what": "The finite model checks every order of two overlapping writes. It covers one email and two owners in separate paths.",
   "files": [
    {
     "p": "docs/audit/model/Transitions.tla",
     "l": "36"
    }
   ],
   "fails": "The old model loses an open or the last owner in four steps.",
   "issues": [
    "The model does not prove unrelated transactions or network behavior."
   ],
   "links": [
    "receipt",
    "owner"
   ]
  }
 ],
 "paths": [
  {
   "id": "respond",
   "title": "RSVP",
   "question": "What happens when a guest opens an invitation?",
   "steps": [
    "lookup",
    "choose",
    "load",
    "answer",
    "menu",
    "review",
    "commit",
    "confirm"
   ],
   "pill": "olive",
   "color": "#56632f"
  },
  {
   "id": "empty",
   "title": "Blank review",
   "question": "What happens when a household has no guests?",
   "steps": [
    "load",
    "repair",
    "roster",
    "answer",
    "review",
    "commit"
   ],
   "pill": "scarlet",
   "color": "#b8402e"
  },
  {
   "id": "send",
   "title": "Email",
   "question": "What happens when a delivery arrives late?",
   "steps": [
    "audience",
    "queue",
    "dispatch",
    "receipt",
    "model"
   ],
   "pill": "denim",
   "color": "#2c3f5c"
  },
  {
   "id": "csv",
   "title": "Import",
   "question": "What happens when an editor imports a file?",
   "steps": [
    "parse",
    "validate",
    "batch",
    "roster",
    "invites",
    "load"
   ],
   "pill": "olive",
   "color": "#56632f"
  },
  {
   "id": "sync",
   "title": "Sync",
   "question": "What happens when someone corrects a sheet match?",
   "steps": [
    "fetch",
    "identity",
    "merge",
    "undo"
   ],
   "pill": "denim",
   "color": "#2c3f5c"
  },
  {
   "id": "plan",
   "title": "Event",
   "question": "What happens when an editor changes an event?",
   "steps": [
    "scope",
    "invites",
    "reorder",
    "delete"
   ],
   "pill": "terracotta",
   "color": "#b9532f"
  },
  {
   "id": "staff",
   "title": "Team",
   "question": "What happens when two owners change access?",
   "steps": [
    "role",
    "invite",
    "owner",
    "remove",
    "model"
   ],
   "pill": "denim",
   "color": "#2c3f5c"
  },
  {
   "id": "seat",
   "title": "Seats",
   "question": "What happens when an editor seats a group?",
   "steps": [
    "commit",
    "table",
    "assign",
    "publish",
    "mates"
   ],
   "pill": "olive",
   "color": "#56632f"
  },
  {
   "id": "money",
   "title": "Costs",
   "question": "What happens when an editor splits a contract?",
   "steps": [
    "allocate",
    "price",
    "split",
    "paid"
   ],
   "pill": "denim",
   "color": "#2c3f5c"
  },
  {
   "id": "counts",
   "title": "Counts",
   "question": "What happens when two events use the same dish?",
   "steps": [
    "commit",
    "totals",
    "estimate",
    "export"
   ],
   "pill": "olive",
   "color": "#56632f"
  },
  {
   "id": "files",
   "title": "Files",
   "question": "What happens when an editor removes a vendor file?",
   "steps": [
    "vendorState",
    "upload",
    "discard"
   ],
   "pill": "terracotta",
   "color": "#b9532f"
  },
  {
   "id": "deploy",
   "title": "Release",
   "question": "What happens before the next release?",
   "steps": [
    "tests",
    "model",
    "migrate",
    "limit",
    "lookup"
   ],
   "pill": "olive",
   "color": "#56632f"
  }
 ],
 "notes": [
  {
   "id": "n0",
   "zone": "entry",
   "q": "Why was Review blank?",
   "a": "An empty roster passed the old checks. It gave Back no question to display. The form now stops before Review.",
   "links": [
    "load",
    "repair"
   ]
  },
  {
   "id": "n1",
   "zone": "mail",
   "q": "Can a late delivery erase an open?",
   "a": "It could on the original branch. The database now compares status during the write. The finite model checks both orders.",
   "links": [
    "receipt",
    "dispatch"
   ]
  },
  {
   "id": "n2",
   "zone": "events",
   "q": "Does an exclusion erase a reply?",
   "a": "No. The old reply can return if an editor restores the invitation. Deletion of the event is a separate action.",
   "links": [
    "invites",
    "delete"
   ]
  },
  {
   "id": "n3",
   "zone": "seats",
   "q": "Can a decline leave a seat?",
   "a": "Yes. A stored seat can outlive a Yes. The guest view hides it. An editor must correct the private chart.",
   "links": [
    "assign",
    "mates"
   ]
  },
  {
   "id": "n4",
   "zone": "vendor",
   "q": "Why can a document disappear?",
   "a": "Storage and PostgreSQL commit separately. A cleanup attempt can also fail. Compare both records before another deletion.",
   "links": [
    "upload",
    "discard"
   ]
  }
 ]
};
