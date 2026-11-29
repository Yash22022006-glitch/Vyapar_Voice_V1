# VyaparVoice Security Specification (Firestore Rules TDD)

## 1. Data Invariants

1. **Authenticated & Verified Access**: Every read/write requires `request.auth != null`, and all writes require `request.auth.token.email_verified == true`.
2. **PII Isolation**: `/users/{userId}` (email, phone, preferences) can only be read or written by `request.auth.uid == userId`; `list` and `delete` are denied.
3. **Workspace Referential Integrity**: `contacts`, `teamMembers`, `projects`, `templates`, `auditLogs`, `actionItems`, `notifications`, `projectCallLinks`, `calls`, and `orders` require an existing `/workspaces/{workspaceId}` owned by `request.auth.uid` on `create`.
4. **Immutable Ownership & Timestamps**: `ownerUid` and `createdAt` (`request.time` on `create`) are immutable on `update`; `updatedAt` must equal `request.time` on `update`.
5. **Summary Confirmation Lock**: Once `callSummaries/{summaryId}.approvalStatus == 'Approved'`, all subsequent `update` operations on that summary are rejected (`PERMISSION_DENIED`).
6. **Order Fulfillment Lock**: Once `orders/{orderId}.fulfillmentStatus == 'completed'` and `businessStatus == 'Delivered'`, updates are blocked; once `approvalStatus == 'Approved'`, item identity (`productName`, `quantity`, `approvalStatus`) cannot be altered—only pricing, PNR/reference, and fulfillment progression fields can update.
7. **Append-Only Audit Logs**: `auditLogs` can only be `create`d and read by the workspace owner; `update` and `delete` are always denied.
8. **Room Code Privacy**: `roomInvites/{roomCode}` forbids `list` queries (`allow list: if false`) and contains zero PII, allowing only `get` by exact room code for signed-in users.
9. **Path ID & Payload Bounds**: Every document path ID must match `^[a-zA-Z0-9_-]{1,128}$`, every string enforces `.size() <= MAX`, and every array enforces `.size() <= MAX` plus element type validation.

## 2. The "Dirty Dozen" Adversarial Payloads

1. **Identity Spoofing on Contact Create**: `{ id: "c-1", ownerUid: "victim-uid", workspaceId: "ws-1", ... }` -> Denied (`ownerUid != request.auth.uid`).
2. **Shadow Ghost Field Injection**: `{ id: "c-1", ownerUid: "<uid>", workspaceId: "ws-1", ..., isAdmin: true }` -> Denied (`keys().hasOnly(...)` rejects unknown keys).
3. **Orphaned Contact Without Valid Workspace**: `{ id: "c-1", ownerUid: "<uid>", workspaceId: "nonexistent-ws", ... }` -> Denied (`exists(/workspaces/nonexistent-ws)` is false).
4. **Unverified Email Write Attempt**: Signed in with `email_verified: false` creating/updating any document -> Denied (`isVerified()` fails).
5. **PII Blanket Read on Another User**: Authenticated user `uid-B` executing `get(/users/uid-A)` or `list(/users)` -> Denied (`userId != request.auth.uid` and `list: if false`).
6. **Confirmed Summary Tampering**: Updating `callSummaries/{id}` where existing `approvalStatus == 'Approved'` -> Denied (terminal lock).
7. **Completed Order Tampering**: Updating `orders/{id}` where existing `fulfillmentStatus == 'completed'` -> Denied (terminal lock).
8. **Audit Log Modification or Deletion**: `update` or `delete` on `/auditLogs/{id}` by owner -> Denied (immutable audit trail).
9. **Client Timestamp Forgery**: Creating a document with `createdAt: Timestamp(2020-01-01)` instead of `request.time` -> Denied (`createdAt != request.time`).
10. **Path ID Poisoning / Traversal**: Document path `/contacts/..%2Fadmin` or 200-char ID -> Denied (`isValidId(contactId)` fails).
11. **Oversized String Denial-of-Wallet**: Creating a contact with `notes` > 1000 chars or `name` > 120 chars -> Denied (`.size()` check fails).
12. **Blanket Collection Listing / Room Enumeration**: `list(/roomInvites)` or `list(/contacts)` without `ownerUid == auth.uid` filter -> Denied.
