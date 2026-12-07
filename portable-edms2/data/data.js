window.EDMS_DATA = {
 "schemaVersion": 1,
 "settings": {
  "projectName": "New project",
  "reviewers": {
   "A": {
    "name": "Review agent",
    "enabled": true,
    "partyId": "p_A"
   },
   "B": {
    "name": "Client",
    "enabled": true,
    "partyId": "p_B"
   }
  },
  "parties": [
   {
    "id": "p_A",
    "name": "Review agent",
    "kind": "reviewer"
   },
   {
    "id": "p_B",
    "name": "Client",
    "kind": "reviewer"
   },
   {
    "id": "p_CTRL",
    "name": "Document controller",
    "kind": "controller"
   }
  ],
  "lists": {
   "finalStatus": [
    "IFI",
    "AFD",
    "AFP",
    "AFC"
   ],
   "issuePurpose": [
    "IFR",
    "IFA",
    "IFI",
    "AFD",
    "AFP",
    "AFC"
   ],
   "reviewResult": [
    {
     "code": "AP",
     "label": "Approved",
     "approves": true
    },
    {
     "code": "AN",
     "label": "Approved with notes",
     "approves": false
    },
    {
     "code": "RJ",
     "label": "Rejected",
     "approves": false
    }
   ]
  },
  "numbering": {
   "trIn": "TR-IN-{0000}",
   "trOut": "TR-OUT-{0000}",
   "crs": "CRS-{0000}",
   "rpl": "RPL-{0000}"
  },
  "customFields": [],
  "views": []
 },
 "documents": [],
 "revisions": [],
 "transmittals": [],
 "commentSheets": [],
 "replySheets": []
};
