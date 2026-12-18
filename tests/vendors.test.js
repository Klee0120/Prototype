const test = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("./helpers");
const { DatabaseSync } = require("node:sqlite");

test("vendors: onboarding/compliance tracker CRUD + authorization", async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  await t.test("a technician cannot list vendors", async () => {
    const res = await server.call("GET", "/api/admin/vendors", { userId: "T1001" });
    assert.equal(res.status, 403);
  });

  await t.test("admin sees an empty list before any vendors exist", async () => {
    const res = await server.call("GET", "/api/admin/vendors", { userId: "ADMIN" });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, []);
  });

  await t.test("a technician cannot create a vendor", async () => {
    const res = await server.call("POST", "/api/admin/vendors", {
      userId: "T1001",
      body: { name: "Hijack Vendor" },
    });
    assert.equal(res.status, 403);
  });

  await t.test("name is required", async () => {
    const res = await server.call("POST", "/api/admin/vendors", { userId: "ADMIN", body: {} });
    assert.equal(res.status, 400);
  });

  await t.test("rejects an invalid status value", async () => {
    const res = await server.call("POST", "/api/admin/vendors", {
      userId: "ADMIN",
      body: { name: "Bad Status Co", cwStatus: "sort-of" },
    });
    assert.equal(res.status, 400);
  });

  let vendorId;
  await t.test("admin can create a vendor, defaulting unset statuses to unknown", async () => {
    const res = await server.call("POST", "/api/admin/vendors", {
      userId: "ADMIN",
      body: { name: "24/7 Fire Protection", jdeVendorNumber: "5865247", toyotaStatus: "approved" },
    });
    assert.equal(res.status, 201);
    assert.equal(res.body.name, "24/7 Fire Protection");
    assert.equal(res.body.jdeVendorNumber, "5865247");
    assert.equal(res.body.toyotaStatus, "approved");
    assert.equal(res.body.cwStatus, "unknown");
    assert.equal(res.body.formsStatus, "unknown");
    vendorId = res.body.id;
  });

  await t.test("the new vendor shows up in the list", async () => {
    const res = await server.call("GET", "/api/admin/vendors", { userId: "ADMIN" });
    assert.equal(res.status, 200);
    assert.equal(res.body.length, 1);
    assert.equal(res.body[0].id, vendorId);
  });

  await t.test("creating a vendor with a JDE # already on file is rejected, not silently duplicated", async () => {
    const res = await server.call("POST", "/api/admin/vendors", {
      userId: "ADMIN",
      body: { name: "Southland Industries", jdeVendorNumber: "5865247" },
    });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /already on file/);
    const list = await server.call("GET", "/api/admin/vendors", { userId: "ADMIN" });
    assert.equal(list.body.length, 1, "no second profile should have been created");
  });

  await t.test("the duplicate JDE # check is whitespace-tolerant -- a stray space can't sneak past it", async () => {
    const res = await server.call("POST", "/api/admin/vendors", {
      userId: "ADMIN",
      body: { name: "Southland Industries", jdeVendorNumber: " 5865247 " },
    });
    assert.equal(res.status, 400);
  });

  let otherVendorId;
  await t.test("a second vendor with its OWN JDE # creates fine", async () => {
    const res = await server.call("POST", "/api/admin/vendors", {
      userId: "ADMIN",
      body: { name: "Momentum Mechanical", jdeVendorNumber: "9981234" },
    });
    assert.equal(res.status, 201);
    otherVendorId = res.body.id;
  });

  await t.test("editing one vendor to another vendor's JDE # is rejected", async () => {
    const res = await server.call("PATCH", `/api/admin/vendors/${otherVendorId}`, {
      userId: "ADMIN",
      body: { name: "Momentum Mechanical", jdeVendorNumber: "5865247" },
    });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /already on file/);
  });

  // Cleanup -- this suite's later tests (delete, etc.) assume vendorId is
  // the only vendor on file; this one only existed to prove the duplicate
  // check against a SECOND vendor, not to stick around.
  await t.test("cleanup: remove the second vendor used for the duplicate-JDE# checks", async () => {
    const res = await server.call("DELETE", `/api/admin/vendors/${otherVendorId}`, { userId: "ADMIN" });
    assert.equal(res.status, 200);
  });

  await t.test("editing a vendor and keeping its own JDE # is never flagged as a duplicate of itself", async () => {
    const res = await server.call("PATCH", `/api/admin/vendors/${vendorId}`, {
      userId: "ADMIN",
      body: { name: "24/7 Fire Protection", jdeVendorNumber: "5865247", phone: "(513) 555-0199" },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.phone, "(513) 555-0199");
  });

  await t.test("a technician cannot edit a vendor", async () => {
    const res = await server.call("PATCH", `/api/admin/vendors/${vendorId}`, {
      userId: "T1001",
      body: { name: "Hijacked" },
    });
    assert.equal(res.status, 403);
  });

  await t.test("admin can edit a vendor's status and detail fields", async () => {
    const res = await server.call("PATCH", `/api/admin/vendors/${vendorId}`, {
      userId: "ADMIN",
      body: {
        name: "24/7 Fire Protection",
        cwStatus: "active",
        toyotaStatus: "approved",
        formsStatus: "outdated",
        phone: "(513) 555-0100",
        services: "Fire/Life Safety",
        successfulInvoiceRecords: 2,
      },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.cwStatus, "active");
    assert.equal(res.body.formsStatus, "outdated");
    assert.equal(res.body.phone, "(513) 555-0100");
    assert.equal(res.body.services, "Fire/Life Safety");
    assert.equal(res.body.successfulInvoiceRecords, 2);
  });

  await t.test("a freshly created vendor's document checks default to incomplete", async () => {
    const res = await server.call("GET", "/api/admin/vendors", { userId: "ADMIN" });
    const vendor = res.body.find((v) => v.id === vendorId);
    assert.equal(vendor.formChecksComplete, false);
    assert.equal(vendor.formChecks.coiIsAcord25_2016_03, false);
  });

  // coiMeetsRequiredLimits/coiMeetsLanguageRequirements drive the Documents
  // tab's VPO Waiver compliance card -- the vast majority of the vendor
  // base predates COI Review entirely and will never have these touched by
  // applyCoiReviewOutcomeToVendor, so they must default (and stay) true,
  // or the card reads "this COI falls short" for a vendor nothing was ever
  // actually found wrong with.
  await t.test("a freshly created vendor is assumed to meet COI limits/language requirements", async () => {
    const res = await server.call("GET", "/api/admin/vendors", { userId: "ADMIN" });
    const vendor = res.body.find((v) => v.id === vendorId);
    assert.equal(vendor.coiMeetsRequiredLimits, true);
    assert.equal(vendor.coiMeetsLanguageRequirements, true);
  });

  await t.test("an unrelated profile edit never silently resets those two flags", async () => {
    await server.call("PATCH", `/api/admin/vendors/${vendorId}`, {
      userId: "ADMIN",
      body: { name: "Momentum Mechanical", phone: "555-0111" },
    });
    const res = await server.call("GET", "/api/admin/vendors", { userId: "ADMIN" });
    const vendor = res.body.find((v) => v.id === vendorId);
    assert.equal(vendor.coiMeetsRequiredLimits, true, "an edit that doesn't mention this field must not reset it");
    assert.equal(vendor.coiMeetsLanguageRequirements, true, "an edit that doesn't mention this field must not reset it");
  });

  await t.test("explicitly setting one of them false sticks through a later unrelated edit", async () => {
    await server.call("PATCH", `/api/admin/vendors/${vendorId}`, {
      userId: "ADMIN",
      body: { name: "Momentum Mechanical", coiMeetsRequiredLimits: false },
    });
    await server.call("PATCH", `/api/admin/vendors/${vendorId}`, {
      userId: "ADMIN",
      body: { name: "Momentum Mechanical", phone: "555-0122" },
    });
    const res = await server.call("GET", "/api/admin/vendors", { userId: "ADMIN" });
    const vendor = res.body.find((v) => v.id === vendorId);
    assert.equal(vendor.coiMeetsRequiredLimits, false, "a real false value must survive an unrelated later edit");
    assert.equal(vendor.coiMeetsLanguageRequirements, true, "untouched by either edit");
  });

  await t.test("checking every document box makes formChecksComplete true", async () => {
    const allChecked = {
      coiIsAcord25_2016_03: true,
      coiMatchesW9: true,
      w9SignedDated: true,
      w9CorrectVersion: true,
      w9HasPhone: true,
      w9HasRemitToAddress: true,
      w9HasName: true,
      achBankLetterhead: true,
      achHasW9Name: true,
      achHasW9Address: true,
    };
    const res = await server.call("PATCH", `/api/admin/vendors/${vendorId}`, {
      userId: "ADMIN",
      body: { name: "24/7 Fire Protection", formChecks: allChecked },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.formChecksComplete, true);

    // Unchecking just one flips it back.
    const uncheckOne = await server.call("PATCH", `/api/admin/vendors/${vendorId}`, {
      userId: "ADMIN",
      body: { name: "24/7 Fire Protection", formChecks: { ...allChecked, achHasW9Address: false } },
    });
    assert.equal(uncheckOne.body.formChecksComplete, false);
  });

  // The old "blank invoice date on file" field (and its 2-year staleness
  // flag) is retired -- a blank invoice is just a template with no real
  // expiration, and there's no reliable shelf-life rule for a W-9 either.
  // A client that still sends w9InvoiceDate is simply ignored, not an
  // error, and no w9InvoiceStale field comes back on the vendor at all.
  await t.test("the retired w9InvoiceDate field is silently ignored, not stored or echoed back", async () => {
    const res = await server.call("PATCH", `/api/admin/vendors/${vendorId}`, {
      userId: "ADMIN",
      body: { name: "24/7 Fire Protection", w9InvoiceDate: "2020-01-01" },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.w9InvoiceDate, undefined);
    assert.equal(res.body.w9InvoiceStale, undefined);
  });

  // The W-9/ACH document checks above used to be separate manual
  // checkboxes -- now the real W-9/Payment onboarding cases drive the same
  // columns automatically (see applyCaseReviewOutcomeToVendorFormChecks in
  // db.js), same precedent as the COI case driving its own two flags.
  await t.test("approving the W-9 case sets w9SignedDated/w9CorrectVersion true", async () => {
    const res = await server.call("POST", `/api/admin/vendors/${vendorId}/requests`, {
      userId: "ADMIN",
      body: { requestType: "Onboarding - W8/W9", status: "Approved" },
    });
    assert.equal(res.status, 201);

    const vendor = (await server.call("GET", "/api/admin/vendors", { userId: "ADMIN" })).body.find((v) => v.id === vendorId);
    assert.equal(vendor.formChecks.w9SignedDated, true);
    assert.equal(vendor.formChecks.w9CorrectVersion, true);
  });

  await t.test("flagging a specific W-9 review-note issue clears only that one flag", async () => {
    const w9Request = (await server.call("GET", `/api/admin/vendors/${vendorId}/requests`, { userId: "ADMIN" })).body.find(
      (r) => r.requestType === "Onboarding - W8/W9"
    );
    const res = await server.call("PATCH", `/api/admin/vendors/${vendorId}/requests/${w9Request.id}`, {
      userId: "ADMIN",
      body: { requestType: "Onboarding - W8/W9", status: "Revisions needed", reviewNotesSelected: ["not_signed_dated"] },
    });
    assert.equal(res.status, 200);

    const vendor = (await server.call("GET", "/api/admin/vendors", { userId: "ADMIN" })).body.find((v) => v.id === vendorId);
    assert.equal(vendor.formChecks.w9SignedDated, false);
    // Not implicated by "not_signed_dated" -- stays whatever it already was (true, from the Approved save above).
    assert.equal(vendor.formChecks.w9CorrectVersion, true);
  });

  await t.test("approving the Payment/ACH case sets all three ACH checks true", async () => {
    const res = await server.call("POST", `/api/admin/vendors/${vendorId}/requests`, {
      userId: "ADMIN",
      body: { requestType: "Onboarding - Payment Details", status: "Approved" },
    });
    assert.equal(res.status, 201);

    const vendor = (await server.call("GET", "/api/admin/vendors", { userId: "ADMIN" })).body.find((v) => v.id === vendorId);
    assert.equal(vendor.formChecks.achBankLetterhead, true);
    assert.equal(vendor.formChecks.achHasW9Name, true);
    assert.equal(vendor.formChecks.achHasW9Address, true);
  });

  await t.test("flagging two ACH review-note issues clears just those two flags", async () => {
    const achRequest = (await server.call("GET", `/api/admin/vendors/${vendorId}/requests`, { userId: "ADMIN" })).body.find(
      (r) => r.requestType === "Onboarding - Payment Details"
    );
    const res = await server.call("PATCH", `/api/admin/vendors/${vendorId}/requests/${achRequest.id}`, {
      userId: "ADMIN",
      body: {
        requestType: "Onboarding - Payment Details",
        status: "Revisions needed",
        reviewNotesSelected: ["not_on_bank_letterhead", "doesnt_match_w9_name"],
      },
    });
    assert.equal(res.status, 200);

    const vendor = (await server.call("GET", "/api/admin/vendors", { userId: "ADMIN" })).body.find((v) => v.id === vendorId);
    assert.equal(vendor.formChecks.achBankLetterhead, false);
    assert.equal(vendor.formChecks.achHasW9Name, false);
    assert.equal(vendor.formChecks.achHasW9Address, true, "not implicated by either chosen reason");
  });

  await t.test("editing an unknown vendor 404s", async () => {
    const res = await server.call("PATCH", "/api/admin/vendors/999999", {
      userId: "ADMIN",
      body: { name: "Nope" },
    });
    assert.equal(res.status, 404);
  });

  await t.test("a technician cannot delete a vendor", async () => {
    const res = await server.call("DELETE", `/api/admin/vendors/${vendorId}`, { userId: "T1001" });
    assert.equal(res.status, 403);
  });

  await t.test("admin can delete a vendor", async () => {
    const res = await server.call("DELETE", `/api/admin/vendors/${vendorId}`, { userId: "ADMIN" });
    assert.equal(res.status, 200);

    const list = await server.call("GET", "/api/admin/vendors", { userId: "ADMIN" });
    assert.deepEqual(list.body, []);
  });

  await t.test("deleting an already-deleted vendor 404s", async () => {
    const res = await server.call("DELETE", `/api/admin/vendors/${vendorId}`, { userId: "ADMIN" });
    assert.equal(res.status, 404);
  });

  await t.test("vendor create/update/delete are audited", async () => {
    const res = await server.call("GET", "/api/audit", { userId: "ADMIN" });
    const actions = res.body.map((e) => e.action);
    assert.ok(actions.includes("VENDOR_CREATED"));
    assert.ok(actions.includes("VENDOR_UPDATED"));
    assert.ok(actions.includes("VENDOR_DELETED"));
  });
});

test("vendors: onboarding tracker (stage, denied reason, case log)", async (t) => {
  const server = await startServer();
  t.after(() => server.close());
  let vendorId;

  await t.test("a newly added vendor defaults to Not Started -- adding a profile isn't itself a decision to start onboarding", async () => {
    const res = await server.call("POST", "/api/admin/vendors", { userId: "ADMIN", body: { name: "Momentum Mechanical" } });
    assert.equal(res.status, 201);
    assert.equal(res.body.onboardingStage, "not_started");
    assert.equal(res.body.deniedReason, "");
    vendorId = res.body.id;
  });

  await t.test("rejects an invalid onboarding stage", async () => {
    const res = await server.call("PATCH", `/api/admin/vendors/${vendorId}`, {
      userId: "ADMIN",
      body: { name: "Momentum Mechanical", onboardingStage: "sort-of-onboarded" },
    });
    assert.equal(res.status, 400);
  });

  await t.test("moving it to Denied with a reason doesn't touch its other fields", async () => {
    const res = await server.call("PATCH", `/api/admin/vendors/${vendorId}`, {
      userId: "ADMIN",
      body: { name: "Momentum Mechanical", phone: "555-0100", onboardingStage: "denied", deniedReason: "ACH issue" },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.onboardingStage, "denied");
    assert.equal(res.body.deniedReason, "ACH issue");
    assert.equal(res.body.phone, "555-0100");
  });

  await t.test("not sending onboardingStage on an unrelated edit leaves the stage alone", async () => {
    const res = await server.call("PATCH", `/api/admin/vendors/${vendorId}`, {
      userId: "ADMIN",
      body: { name: "Momentum Mechanical", phone: "555-0199" },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.onboardingStage, "denied");
    assert.equal(res.body.deniedReason, "ACH issue");
    assert.equal(res.body.phone, "555-0199");
  });

  await t.test("stage changes are audited distinctly from a plain update", async () => {
    const res = await server.call("GET", "/api/audit", { userId: "ADMIN" });
    const entry = res.body.find((e) => e.action === "VENDOR_ONBOARDING_STAGE_CHANGED");
    assert.ok(entry, "expected a VENDOR_ONBOARDING_STAGE_CHANGED audit entry");
    assert.match(entry.details, /ACH issue/);
  });

  await t.test("a technician cannot read a vendor's case log", async () => {
    const res = await server.call("GET", `/api/admin/vendors/${vendorId}/requests`, { userId: "T1001" });
    assert.equal(res.status, 403);
  });

  await t.test("case log starts empty", async () => {
    const res = await server.call("GET", `/api/admin/vendors/${vendorId}/requests`, { userId: "ADMIN" });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, []);
  });

  await t.test("logging a status update appears in the case log and bumps the vendor's own activity clock", async () => {
    const before = await server.call("GET", "/api/admin/vendors", { userId: "ADMIN" });
    const beforeUpdatedAt = before.body.find((v) => v.id === vendorId).updatedAt;

    // Guarantee a measurable clock difference regardless of how fast the
    // two calls happen to run back to back.
    await new Promise((resolve) => setTimeout(resolve, 5));

    const res = await server.call("POST", `/api/admin/vendors/${vendorId}/requests`, {
      userId: "ADMIN",
      body: { requestType: "Status Update", status: "Waiting on COI from vendor" },
    });
    assert.equal(res.status, 201);
    assert.equal(res.body.length, 1);
    assert.equal(res.body[0].status, "Waiting on COI from vendor");

    const after = await server.call("GET", "/api/admin/vendors", { userId: "ADMIN" });
    const afterUpdatedAt = after.body.find((v) => v.id === vendorId).updatedAt;
    assert.ok(new Date(afterUpdatedAt) > new Date(beforeUpdatedAt), "expected updatedAt to advance after a case-log entry");
  });

  await t.test("updating a case log entry's status is reflected and re-audited as vendor activity", async () => {
    const list = await server.call("GET", `/api/admin/vendors/${vendorId}/requests`, { userId: "ADMIN" });
    const entryId = list.body[0].id;
    const res = await server.call("PATCH", `/api/admin/vendors/${vendorId}/requests/${entryId}`, {
      userId: "ADMIN",
      body: { requestType: "Status Update", status: "COI received -- reviewing" },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body[0].status, "COI received -- reviewing");
  });
});

// ServiceEdge itself tracks onboarding as separate COI / W-9 / Payment
// Details cases, each independently approved or denied, and re-submitting
// after a denial opens a brand new case rather than editing the old one.
// onboardingStage mirrors that: it's derived from the latest case of each
// type, not set by hand, so it stays correct through exactly that
// deny-then-reopen-a-new-case pattern.
test("vendors: onboarding stage derives from COI/W-9/Payment/Blank Invoice case status", async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  const create = await server.call("POST", "/api/admin/vendors", { userId: "ADMIN", body: { name: "Morley and Associates" } });
  const vendorId = create.body.id;

  await t.test("no cases yet -- defaults to Not Started from creation", async () => {
    assert.equal(create.body.onboardingStage, "not_started");
  });

  async function logCase(requestType, status, referenceNumber) {
    return server.call("POST", `/api/admin/vendors/${vendorId}/requests`, {
      userId: "ADMIN",
      body: { requestType, status, referenceNumber },
    });
  }

  await t.test("one case approved, two still missing -- stays In Progress", async () => {
    const res = await logCase("Onboarding - COI", "Approved", "00801516");
    assert.equal(res.status, 201);
    const vendor = await server.call("GET", "/api/admin/vendors", { userId: "ADMIN" });
    assert.equal(vendor.body.find((v) => v.id === vendorId).onboardingStage, "in_progress");
  });

  await t.test("a case denied moves the vendor to Denied", async () => {
    await logCase("Onboarding - W8/W9", "Denied", "00801509b");
    const vendor = await server.call("GET", "/api/admin/vendors", { userId: "ADMIN" });
    assert.equal(vendor.body.find((v) => v.id === vendorId).onboardingStage, "denied");
  });

  await t.test("re-submitting opens a new case rather than editing the denied one, and approving it clears Denied", async () => {
    await logCase("Onboarding - W8/W9", "Approved", "00801509");
    const vendor = await server.call("GET", "/api/admin/vendors", { userId: "ADMIN" });
    // COI and W-9 are approved, Payment hasn't had a case logged yet.
    assert.equal(vendor.body.find((v) => v.id === vendorId).onboardingStage, "in_progress");
  });

  await t.test("all four required cases approved advances the parent to Ready for Toyota, but onboardingStage stays In Progress", async () => {
    await logCase("Onboarding - Payment Details", "Denied", "00801515");
    await logCase("Onboarding - Payment Details", "Approved", "00809233");
    await logCase("Onboarding - Blank Invoice", "Approved", "00809500");
    const vendor = await server.call("GET", "/api/admin/vendors", { userId: "ADMIN" });
    const v = vendor.body.find((v) => v.id === vendorId);
    assert.equal(v.parentStage, "ready_for_toyota");
    assert.equal(v.onboardingStage, "in_progress");
    assert.equal(v.onboardingCwApproved, true);
    assert.equal(v.onboardingToyotaApproved, false);
  });

  await t.test("submit to Toyota records submission, not approval", async () => {
    const res = await server.call("POST", `/api/admin/vendors/${vendorId}/submit-to-toyota`, { userId: "ADMIN" });
    assert.equal(res.status, 200);
    assert.equal(res.body.parentStage, "submitted_to_toyota");
    assert.equal(res.body.onboardingStage, "in_progress");
    assert.equal(res.body.onboardingToyotaApproved, false);
  });

  await t.test("recording Toyota's approval moves the parent to Approved and the vendor to Onboarded", async () => {
    const res = await server.call("POST", `/api/admin/vendors/${vendorId}/record-toyota-approval`, { userId: "ADMIN" });
    assert.equal(res.status, 200);
    assert.equal(res.body.parentStage, "approved");
    assert.equal(res.body.onboardingStage, "onboarded");
    assert.equal(res.body.onboardingToyotaApproved, true);
  });

  await t.test("stage-changing case updates are audited", async () => {
    const res = await server.call("GET", "/api/audit", { userId: "ADMIN" });
    const entries = res.body.filter((e) => e.action === "VENDOR_ONBOARDING_STAGE_CHANGED" && e.details.includes("Morley"));
    assert.ok(entries.some((e) => e.details.includes("denied")), "expected an audit entry for moving to denied");
    assert.ok(entries.some((e) => e.details.includes("onboarded")), "expected an audit entry for moving to onboarded");
  });

  await t.test("bulk case-summary endpoint returns the latest case of each type", async () => {
    const res = await server.call("GET", "/api/admin/vendors/onboarding/case-summary", { userId: "ADMIN" });
    assert.equal(res.status, 200);
    assert.equal(res.body.caseTypes.length, 4);
    const summary = res.body.summaries[vendorId];
    assert.equal(summary.coi.status, "Approved");
    assert.equal(summary.w9.status, "Approved");
    assert.equal(summary.payment.status, "Approved");
    assert.equal(summary.payment.referenceNumber, "00809233");
  });

  await t.test("a technician cannot read the bulk case-summary either", async () => {
    const res = await server.call("GET", "/api/admin/vendors/onboarding/case-summary", { userId: "T1001" });
    assert.equal(res.status, 403);
  });
});

// A case's status has to stay an exact match against "approved"/"denied"
// for deriveOnboardingStage to keep working -- so a reason like "missing
// Auto Liability language" needs its own column, not text appended onto
// status itself.
test("vendors: a case can carry a note without corrupting stage derivation", async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  const create = await server.call("POST", "/api/admin/vendors", { userId: "ADMIN", body: { name: "Needs Adjustment Co" } });
  const vendorId = create.body.id;

  await t.test("logging a case with a note stores both separately", async () => {
    const res = await server.call("POST", `/api/admin/vendors/${vendorId}/requests`, {
      userId: "ADMIN",
      body: { requestType: "Onboarding - COI", status: "Needs Adjustment", note: "Missing Auto Liability language" },
    });
    assert.equal(res.status, 201);
    assert.equal(res.body[0].status, "Needs Adjustment");
    assert.equal(res.body[0].note, "Missing Auto Liability language");
  });

  await t.test("a note doesn't move the vendor to Denied or Onboarded -- status alone still drives that", async () => {
    const vendor = await server.call("GET", "/api/admin/vendors", { userId: "ADMIN" });
    assert.equal(vendor.body.find((v) => v.id === vendorId).onboardingStage, "in_progress");
  });

  await t.test("updating a case entry can change the note independently of status", async () => {
    const list = await server.call("GET", `/api/admin/vendors/${vendorId}/requests`, { userId: "ADMIN" });
    const entryId = list.body[0].id;
    const res = await server.call("PATCH", `/api/admin/vendors/${vendorId}/requests/${entryId}`, {
      userId: "ADMIN",
      body: { requestType: "Onboarding - COI", status: "Approved", note: "Resubmitted with correct language" },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body[0].status, "Approved");
    assert.equal(res.body[0].note, "Resubmitted with correct language");
  });

  await t.test("a case logged with no note at all defaults to an empty string, not null", async () => {
    const res = await server.call("POST", `/api/admin/vendors/${vendorId}/requests`, {
      userId: "ADMIN",
      body: { requestType: "Onboarding - W8/W9", status: "New" },
    });
    assert.equal(res.body[0].note, "");
  });
});

test("vendors: a case's 'as of' date is a record-keeping field, separate from when it was logged, and editable", async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  const create = await server.call("POST", "/api/admin/vendors", { userId: "ADMIN", body: { name: "As Of Co" } });
  const vendorId = create.body.id;

  await t.test("an explicit asOf is stored as given, independent of when the entry was actually logged", async () => {
    const res = await server.call("POST", `/api/admin/vendors/${vendorId}/requests`, {
      userId: "ADMIN",
      body: { requestType: "Onboarding - COI", status: "Needs Adjustment", note: "Missing E&O", asOf: "2026-09-15" },
    });
    assert.equal(res.status, 201);
    assert.equal(res.body[0].asOf, "2026-09-15");
  });

  await t.test("omitting asOf defaults to today, not null", async () => {
    const res = await server.call("POST", `/api/admin/vendors/${vendorId}/requests`, {
      userId: "ADMIN",
      body: { requestType: "Onboarding - W8/W9", status: "New" },
    });
    const today = new Date().toISOString().slice(0, 10);
    assert.equal(res.body[0].asOf, today);
  });

  await t.test("editing an entry in place (PATCH) can correct its asOf date without creating a new log row", async () => {
    const before = await server.call("GET", `/api/admin/vendors/${vendorId}/requests`, { userId: "ADMIN" });
    const coiEntry = before.body.find((e) => e.requestType === "Onboarding - COI");
    const countBefore = before.body.length;

    const res = await server.call("PATCH", `/api/admin/vendors/${vendorId}/requests/${coiEntry.id}`, {
      userId: "ADMIN",
      body: { requestType: "Onboarding - COI", status: "Needs Adjustment", note: "Missing E&O", asOf: "2026-09-20" },
    });
    assert.equal(res.status, 200);
    const updated = res.body.find((e) => e.id === coiEntry.id);
    assert.equal(updated.asOf, "2026-09-20", "the corrected date should be stored, not the original or today's date");
    assert.equal(res.body.length, countBefore, "editing in place must not add a new row");
  });

  await t.test("the bulk case-summary endpoint (the Onboarding board's data source) also carries asOf", async () => {
    const res = await server.call("GET", "/api/admin/vendors/onboarding/case-summary", { userId: "ADMIN" });
    assert.equal(res.body.summaries[vendorId].coi.asOf, "2026-09-20");
  });
});

test("vendors: compliance follow-up task is generated/closed automatically", async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  const create = await server.call("POST", "/api/admin/vendors", { userId: "ADMIN", body: { name: "Arbon Equipment" } });
  const vendorId = create.body.id;

  // This vendor was created by ADMIN with no PO/WOM matched to it yet, so
  // findAdminForVendor (db.js) routes its compliance task to ADMIN directly
  // (assignedRole: "admin") rather than the old untargeted "financial"
  // role bucket -- hence role=admin here, not role=financial.
  async function findComplianceTask() {
    const tasks = await server.call("GET", "/api/tasks?view=team&role=admin&category=vendor_compliance", { userId: "ADMIN" });
    return tasks.body.find((t2) => t2.relatedVendorId === vendorId);
  }

  await t.test("a freshly created vendor (incomplete doc checks by default) gets a compliance follow-up task", async () => {
    // Reading the task board is what catches this up, same as WOM lifecycle tasks.
    await server.call("GET", "/api/tasks?view=team", { userId: "ADMIN" });
    const task = await findComplianceTask();
    assert.ok(task, "expected a vendor_compliance task for this new, not-yet-compliant vendor");
    assert.equal(task.priority, "normal");
    assert.ok(task.description.includes("document checks"));
  });

  await t.test("it can be snoozed like any other task", async () => {
    const task = await findComplianceTask();
    const tomorrow = new Date(Date.now() + 86400000).toISOString();
    const res = await server.call("POST", `/api/tasks/${task.id}/reschedule`, {
      userId: "ADMIN",
      body: { snoozedUntil: tomorrow, note: "Waiting on vendor to send updated COI." },
    });
    assert.equal(res.status, 200);
    assert.ok(res.body.snoozedUntil);
    // Un-snooze again so later assertions in this test aren't chasing a
    // task that's filtered out of the default views by its own snooze.
    await server.call("POST", `/api/tasks/${task.id}/unsnooze`, { userId: "ADMIN" });
  });

  await t.test("fixing every compliance gap auto-closes the task", async () => {
    const allChecked = {
      coiIsAcord25_2016_03: true,
      coiMatchesW9: true,
      w9SignedDated: true,
      w9CorrectVersion: true,
      w9HasPhone: true,
      w9HasRemitToAddress: true,
      w9HasName: true,
      achBankLetterhead: true,
      achHasW9Name: true,
      achHasW9Address: true,
    };
    await server.call("PATCH", `/api/admin/vendors/${vendorId}`, {
      userId: "ADMIN",
      body: { name: "Arbon Equipment", formChecks: allChecked, formsStatus: "current" },
    });
    await server.call("GET", "/api/tasks?view=team", { userId: "ADMIN" });
    const taskList = await server.call("GET", "/api/tasks?view=team&category=vendor_compliance&status=completed", { userId: "ADMIN" });
    const task = taskList.body.find((t2) => t2.relatedVendorId === vendorId);
    assert.ok(task, "expected the completed compliance task to show up under status=completed");
    assert.equal(task.status, "completed", "expected the task to auto-complete once every gap is closed");
  });

  await t.test("an expired COI upload alone (even with checks/forms otherwise fine) reopens it", async () => {
    await server.upload("/api/files", {
      userId: "ADMIN",
      fields: { relatedType: "vendor", relatedId: String(vendorId), category: "coi", expiresAt: "2020-01-01" },
      fileName: "coi.pdf",
    });
    await server.call("GET", "/api/tasks?view=team", { userId: "ADMIN" });
    const taskList = await server.call("GET", "/api/tasks?view=team&category=vendor_compliance", { userId: "ADMIN" });
    const task = taskList.body.find((t2) => t2.relatedVendorId === vendorId);
    assert.equal(task.status, "open", "expected an expired COI document to reopen the compliance task");
    assert.ok(task.description.includes("expired"));
  });

  await t.test("a comment logged on it is visible from the vendor's own compliance-tasks endpoint", async () => {
    const taskList = await server.call("GET", "/api/tasks?view=team&category=vendor_compliance", { userId: "ADMIN" });
    const task = taskList.body.find((t2) => t2.relatedVendorId === vendorId);
    await server.call("POST", `/api/tasks/${task.id}/comments`, { userId: "ADMIN", body: { body: "Called vendor, new COI coming Friday." } });

    const res = await server.call("GET", `/api/admin/vendors/${vendorId}/compliance-tasks`, { userId: "ADMIN" });
    assert.equal(res.status, 200);
    assert.ok(res.body.length >= 1);
    const found = res.body.find((t2) => t2.id === task.id);
    assert.ok(found.comments.some((c) => c.body === "Called vendor, new COI coming Friday."));
  });

  await t.test("a technician cannot see a vendor's compliance tasks", async () => {
    const res = await server.call("GET", `/api/admin/vendors/${vendorId}/compliance-tasks`, { userId: "T1001" });
    assert.equal(res.status, 403);
  });

  await t.test("compliance tasks for an unknown vendor 404", async () => {
    const res = await server.call("GET", "/api/admin/vendors/999999/compliance-tasks", { userId: "ADMIN" });
    assert.equal(res.status, 404);
  });
});

test("vendors: territory-derived compliance routing (findAdminForVendor)", async (t) => {
  const server = await startServer();
  t.after(() => server.close());
  const db = require("../server/data/db");
  const { DatabaseSync } = require("node:sqlite");
  const raw = new DatabaseSync(process.env.LABOR_DB_PATH);

  db.createLocation("EASTLOC", "East Test Site", null, "East", null, "East", null);
  await server.call("POST", "/api/admin/admins", {
    userId: "ADMIN",
    body: { id: "ADMIN-EAST", name: "East Admin", pin: "EastAdmin1!", homeLocationCode: "EASTLOC" },
  });

  function insertMatchedPo(vendorId, region) {
    const now = new Date().toISOString();
    raw
      .prepare(
        `INSERT INTO pos (composite_key, vendor_id, region, po_amount, lifecycle_status, first_imported_at, last_seen_at, created_at, updated_at)
         VALUES (?, ?, ?, 1000, 'active', ?, ?, ?, ?)`
      )
      .run(`TEST-PO-${vendorId}-${region}`, vendorId, region, now, now, now, now);
  }

  await t.test("a vendor matched to a PO in a territory routes its compliance task to that territory's admin", async () => {
    const create = await server.call("POST", "/api/admin/vendors", { userId: "ADMIN", body: { name: "East Fixtures Co" } });
    const vendorId = create.body.id;
    insertMatchedPo(vendorId, "East");

    const tasks = await server.call("GET", "/api/tasks?view=team&role=admin&category=vendor_compliance", { userId: "ADMIN" });
    const task = tasks.body.find((t2) => t2.relatedVendorId === vendorId);
    assert.ok(task, "expected a compliance task routed to an admin");
    assert.equal(task.assignedTo, "ADMIN-EAST", "expected it routed to the admin whose home territory matches the vendor's own");
  });

  await t.test("the vendor's own territories (derived) show up in the API response", async () => {
    const create = await server.call("POST", "/api/admin/vendors", { userId: "ADMIN", body: { name: "Midwest Fixtures Co" } });
    const vendorId = create.body.id;
    insertMatchedPo(vendorId, "Midwest");

    const res = await server.call("GET", "/api/admin/vendors", { userId: "ADMIN" });
    const vendor = res.body.find((v) => v.id === vendorId);
    assert.deepEqual(vendor.territories, ["Midwest"]);
  });

  await t.test("a vendor matched in two territories returns both", async () => {
    const create = await server.call("POST", "/api/admin/vendors", { userId: "ADMIN", body: { name: "Multi-Territory Co" } });
    const vendorId = create.body.id;
    insertMatchedPo(vendorId, "Midwest");
    insertMatchedPo(vendorId, "East");

    const res = await server.call("GET", "/api/admin/vendors", { userId: "ADMIN" });
    const vendor = res.body.find((v) => v.id === vendorId);
    assert.deepEqual(vendor.territories, ["East", "Midwest"]);
  });

  await t.test("a freshly created vendor with no PO/WOM match yet has no derived territory and is attributed to its creator", async () => {
    const create = await server.call("POST", "/api/admin/vendors", { userId: "ADMIN", body: { name: "Brand New Co" } });
    const vendorId = create.body.id;

    const res = await server.call("GET", "/api/admin/vendors", { userId: "ADMIN" });
    const vendor = res.body.find((v) => v.id === vendorId);
    assert.deepEqual(vendor.territories, []);
    assert.equal(vendor.createdBy, "ADMIN");
  });
});

test("vendors: explicit denial (cost/service, not just a document case) + reinstate", async (t) => {
  const server = await startServer();
  t.after(() => server.close());
  let vendorId;

  await t.test("the reason list is available", async () => {
    const res = await server.call("GET", "/api/admin/vendors/denial-reasons", { userId: "ADMIN" });
    assert.equal(res.status, 200);
    const keys = res.body.map((r) => r.key);
    assert.deepEqual(keys, ["insurance", "payment_ach", "document_chasing", "vendor_unresponsive", "unacceptable_service", "cost", "other"]);
  });

  await t.test("set up a vendor with all four required cases approved and Toyota's approval recorded (fully onboarded)", async () => {
    const res = await server.call("POST", "/api/admin/vendors", { userId: "ADMIN", body: { name: "Overpriced Overhead Doors" } });
    vendorId = res.body.id;
    for (const requestType of ["Onboarding - COI", "Onboarding - W8/W9", "Onboarding - Payment Details", "Onboarding - Blank Invoice"]) {
      await server.call("POST", `/api/admin/vendors/${vendorId}/requests`, { userId: "ADMIN", body: { requestType, status: "Approved" } });
    }
    await server.call("POST", `/api/admin/vendors/${vendorId}/submit-to-toyota`, { userId: "ADMIN" });
    await server.call("POST", `/api/admin/vendors/${vendorId}/record-toyota-approval`, { userId: "ADMIN" });
    const vendor = await server.call("GET", "/api/admin/vendors", { userId: "ADMIN" });
    assert.equal(vendor.body.find((v) => v.id === vendorId).onboardingStage, "onboarded");
  });

  await t.test("a technician cannot deny a vendor", async () => {
    const res = await server.call("POST", `/api/admin/vendors/${vendorId}/deny`, { userId: "T1001", body: { category: "cost" } });
    assert.equal(res.status, 403);
  });

  await t.test("rejects an unknown reason category", async () => {
    const res = await server.call("POST", `/api/admin/vendors/${vendorId}/deny`, { userId: "ADMIN", body: { category: "too_slow" } });
    assert.equal(res.status, 400);
  });

  await t.test("admin can deny an otherwise fully-onboarded vendor for cost -- no case captures that", async () => {
    const res = await server.call("POST", `/api/admin/vendors/${vendorId}/deny`, {
      userId: "ADMIN",
      body: { category: "cost", reason: "Quoted 2x the next vendor for the same scope" },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.onboardingStage, "denied");
    assert.equal(res.body.deniedReasonCategory, "cost");
    assert.equal(res.body.deniedReason, "Quoted 2x the next vendor for the same scope");
  });

  await t.test("the denial is audited with its reason label", async () => {
    const res = await server.call("GET", "/api/audit", { userId: "ADMIN" });
    const entry = res.body.find((e) => e.action === "VENDOR_ONBOARDING_STAGE_CHANGED" && /Cost/.test(e.details));
    assert.ok(entry, "expected an audit entry naming the Cost reason");
  });

  await t.test("logging an unrelated case afterward does not silently clear the manual denial", async () => {
    await server.call("POST", `/api/admin/vendors/${vendorId}/requests`, {
      userId: "ADMIN",
      body: { requestType: "Onboarding - COI", status: "Approved", note: "Renewed COI on file" },
    });
    const vendor = await server.call("GET", "/api/admin/vendors", { userId: "ADMIN" });
    assert.equal(vendor.body.find((v) => v.id === vendorId).onboardingStage, "denied");
  });

  await t.test("a technician cannot reinstate a vendor", async () => {
    const res = await server.call("POST", `/api/admin/vendors/${vendorId}/reinstate`, { userId: "T1001" });
    assert.equal(res.status, 403);
  });

  await t.test("reinstating clears the manual denial and recomputes from actual case history", async () => {
    const res = await server.call("POST", `/api/admin/vendors/${vendorId}/reinstate`, { userId: "ADMIN" });
    assert.equal(res.status, 200);
    assert.equal(res.body.deniedReasonCategory, "");
    assert.equal(res.body.deniedReason, "");
    // All four required cases are still approved (W-9/Payment/Blank Invoice from setup, COI re-approved above).
    assert.equal(res.body.onboardingStage, "onboarded");
  });

  await t.test("denying and reinstating an unknown vendor 404s", async () => {
    const denyRes = await server.call("POST", "/api/admin/vendors/999999/deny", { userId: "ADMIN", body: { category: "cost" } });
    assert.equal(denyRes.status, 404);
    const reinstateRes = await server.call("POST", "/api/admin/vendors/999999/reinstate", { userId: "ADMIN" });
    assert.equal(reinstateRes.status, 404);
  });
});

// "Not Required" -- a vendor that's already fine (usually one that
// predates this tracker) but keeps getting pulled onto the Onboarding
// board as "in_progress" by routine case activity. Distinct from denied:
// never blocks a technician from using the vendor (isReadyForTechs),
// never implies rejection, but is just as sticky against being silently
// re-derived by case activity.
test("vendors: mark onboarding Not Required -- the non-denial way to close a case", async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  const create = await server.call("POST", "/api/admin/vendors", { userId: "ADMIN", body: { name: "Legacy Landscaping Co" } });
  const vendorId = create.body.id;
  assert.equal(create.body.onboardingStage, "not_started");

  // Routine case activity (a COI renewal, say) pulls them onto the board.
  await server.call("POST", `/api/admin/vendors/${vendorId}/requests`, {
    userId: "ADMIN",
    body: { requestType: "Onboarding - COI", status: "Approved" },
  });
  const afterCase = await server.call("GET", "/api/admin/vendors", { userId: "ADMIN" });
  assert.equal(afterCase.body.find((v) => v.id === vendorId).onboardingStage, "in_progress");

  await t.test("a technician cannot mark a vendor not required", async () => {
    const res = await server.call("POST", `/api/admin/vendors/${vendorId}/not-required`, { userId: "T1001" });
    assert.equal(res.status, 403);
  });

  await t.test("marking it Not Required closes it out, with an optional note", async () => {
    const res = await server.call("POST", `/api/admin/vendors/${vendorId}/not-required`, {
      userId: "ADMIN",
      body: { reason: "Predates the tracker, real paperwork on file outside this system" },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.onboardingStage, "not_required");
    assert.equal(res.body.notRequiredReason, "Predates the tracker, real paperwork on file outside this system");
    assert.equal(res.body.deniedReasonCategory, "", "not a denial -- no denial reason set");
  });

  await t.test("the mark is audited", async () => {
    const res = await server.call("GET", "/api/audit", { userId: "ADMIN" });
    const entry = res.body.find((e) => e.action === "VENDOR_ONBOARDING_STAGE_CHANGED" && /Not Required/.test(e.details));
    assert.ok(entry, "expected an audit entry naming the Not Required mark");
  });

  await t.test("more case activity afterward does not silently clear the Not Required mark", async () => {
    await server.call("POST", `/api/admin/vendors/${vendorId}/requests`, {
      userId: "ADMIN",
      body: { requestType: "Onboarding - W8/W9", status: "Approved" },
    });
    const vendor = await server.call("GET", "/api/admin/vendors", { userId: "ADMIN" });
    assert.equal(vendor.body.find((v) => v.id === vendorId).onboardingStage, "not_required");
  });

  await t.test("reinstate (the same route denied uses) clears it and re-derives from real case history", async () => {
    const res = await server.call("POST", `/api/admin/vendors/${vendorId}/reinstate`, { userId: "ADMIN" });
    assert.equal(res.status, 200);
    assert.equal(res.body.notRequiredReason, "");
    // Two of the four required cases are Approved (COI, W-9) -- not enough for onboarded, but real activity exists.
    assert.equal(res.body.onboardingStage, "in_progress");
  });

  await t.test("not-required and deny are mutually exclusive -- denying clears a prior Not Required mark", async () => {
    await server.call("POST", `/api/admin/vendors/${vendorId}/not-required`, { userId: "ADMIN", body: {} });
    const denyRes = await server.call("POST", `/api/admin/vendors/${vendorId}/deny`, { userId: "ADMIN", body: { category: "cost" } });
    assert.equal(denyRes.body.onboardingStage, "denied");
    assert.equal(denyRes.body.notRequiredReason, "", "the earlier Not Required mark is cleared by denying");
  });

  await t.test("and marking not-required clears a prior denial", async () => {
    const res = await server.call("POST", `/api/admin/vendors/${vendorId}/not-required`, { userId: "ADMIN", body: { reason: "Reconsidered" } });
    assert.equal(res.body.onboardingStage, "not_required");
    assert.equal(res.body.deniedReasonCategory, "", "the earlier denial is cleared by marking not-required");
  });

  await t.test("marking an unknown vendor not required 404s", async () => {
    const res = await server.call("POST", "/api/admin/vendors/999999/not-required", { userId: "ADMIN", body: {} });
    assert.equal(res.status, 404);
  });
});

test("vendors: notify vendor of an expired COI/W-9/ACH document", async (t) => {
  const server = await startServer();
  t.after(() => server.close());
  let vendorId;

  await t.test("set up a vendor with no documents on file", async () => {
    const res = await server.call("POST", "/api/admin/vendors", {
      userId: "ADMIN",
      body: { name: "Expiring Docs Co", email: "ops@expiringdocs.test" },
    });
    vendorId = res.body.id;
  });

  await t.test("a technician cannot trigger the notification", async () => {
    const res = await server.call("POST", `/api/admin/vendors/${vendorId}/notify-expired-docs`, { userId: "T1001" });
    assert.equal(res.status, 403);
  });

  await t.test("nothing expired yet -- rejected", async () => {
    const res = await server.call("POST", `/api/admin/vendors/${vendorId}/notify-expired-docs`, { userId: "ADMIN" });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /no expired/i);
  });

  await t.test("after a COI expires, it's listed and the vendor's list shows it too", async () => {
    await server.upload("/api/files", {
      userId: "ADMIN",
      fields: { relatedType: "vendor", relatedId: String(vendorId), category: "coi", expiresAt: "2020-01-01" },
      fileName: "coi.pdf",
    });
    const list = await server.call("GET", "/api/admin/vendors", { userId: "ADMIN" });
    const v = list.body.find((v2) => v2.id === vendorId);
    assert.deepEqual(v.expiredComplianceCategories, ["coi"]);

    const res = await server.call("POST", `/api/admin/vendors/${vendorId}/notify-expired-docs`, { userId: "ADMIN" });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.categories, ["coi"]);
    // No SMTP configured in tests -- the route still succeeds, just reports it wasn't actually delivered.
    assert.equal(res.body.sent, false);
  });

  await t.test("the notification is audited", async () => {
    const audit = await server.call("GET", "/api/audit", { userId: "ADMIN" });
    const entry = audit.body.find((e) => e.action === "VENDOR_NOTIFIED_EXPIRED_DOCS");
    assert.ok(entry);
    assert.match(entry.details, /Expiring Docs Co/);
    assert.match(entry.details, /Certificate of Insurance/);
  });

  await t.test("a vendor with no email on file is rejected", async () => {
    const noEmail = await server.call("POST", "/api/admin/vendors", { userId: "ADMIN", body: { name: "No Email Co" } });
    await server.upload("/api/files", {
      userId: "ADMIN",
      fields: { relatedType: "vendor", relatedId: String(noEmail.body.id), category: "w9", expiresAt: "2020-01-01" },
      fileName: "w9.pdf",
    });
    const res = await server.call("POST", `/api/admin/vendors/${noEmail.body.id}/notify-expired-docs`, { userId: "ADMIN" });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /no email/i);
  });

  await t.test("an unknown vendor 404s", async () => {
    const res = await server.call("POST", "/api/admin/vendors/999999/notify-expired-docs", { userId: "ADMIN" });
    assert.equal(res.status, 404);
  });
});

// The Work & Costs tab's "PO Open vs. GL Applied" rollup -- same
// never-double-count remaining calculation as Spend Analysis's own
// "current estimated PO" checkbox, just grouped by vendor instead of
// category/territory. See db.getVendorPoGlRollup.
test("vendors: PO-open vs. GL-applied rollup", async (t) => {
  const { DatabaseSync } = require("node:sqlite");
  const server = await startServer();
  t.after(() => server.close());

  const db = require("../server/data/db");
  const raw = new DatabaseSync(process.env.LABOR_DB_PATH);
  const now = new Date().toISOString();

  const vendorRes = await server.call("POST", "/api/admin/vendors", { userId: "ADMIN", body: { name: "Rollup Test Vendor" } });
  const vendorId = vendorRes.body.id;

  function insertPo({ composite, poNumber, poAmount, lifecycleStatus }) {
    const result = raw
      .prepare(
        `INSERT INTO pos (composite_key, po_number, po_amount, vendor_id, lifecycle_status,
         first_imported_at, last_seen_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(composite, poNumber, poAmount, vendorId, lifecycleStatus || "active", now, now, now, now);
    return Number(result.lastInsertRowid);
  }

  await t.test("a vendor with no POs on file gets an all-zero rollup", async () => {
    const res = await server.call("GET", `/api/admin/vendors/${vendorId}/po-gl-rollup`, { userId: "ADMIN" });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { poOpenTotal: 0, poOpenCount: 0, glAppliedTotal: 0, glAppliedPoCount: 0 });
  });

  await t.test("a PO with no GL activity counts entirely as open, nothing applied", async () => {
    const poId = insertPo({ composite: "roll-1", poNumber: "PO97001", poAmount: 400 });

    const res = await server.call("GET", `/api/admin/vendors/${vendorId}/po-gl-rollup`, { userId: "ADMIN" });
    assert.equal(res.body.poOpenTotal, 400);
    assert.equal(res.body.poOpenCount, 1);
    assert.equal(res.body.glAppliedTotal, 0);
    assert.equal(res.body.glAppliedPoCount, 0);

    raw.prepare("DELETE FROM pos WHERE id = ?").run(poId);
  });

  await t.test("a partially-matched PO splits between open and applied, never double-counted", async () => {
    const poId = insertPo({ composite: "roll-2", poNumber: "PO97002", poAmount: 1000 });
    db.importGlEntries([{ glDate: "2026-09-01", objectAccount: "647200 - Gen B&A~Cell Phone", amount: 350, purchaseOrder: "PO97002" }], 18, 26, "ADMIN", "t-rollup.xlsx");
    raw.prepare("UPDATE gl_entries SET matched_po_id = ? WHERE purchase_order = 'PO97002'").run(poId);

    const res = await server.call("GET", `/api/admin/vendors/${vendorId}/po-gl-rollup`, { userId: "ADMIN" });
    assert.equal(res.body.poOpenTotal, 650, "1000 - 350 already applied = 650 still open");
    assert.equal(res.body.glAppliedTotal, 350);
    assert.equal(res.body.glAppliedPoCount, 1);

    raw.prepare("DELETE FROM pos WHERE id = ?").run(poId);
    raw.prepare("DELETE FROM gl_entries WHERE purchase_order = 'PO97002'").run();
  });

  await t.test("a needs_organization PO's GL activity still counts as applied, but it contributes no open amount", async () => {
    const poId = insertPo({ composite: "roll-3", poNumber: "PO97003", poAmount: 500, lifecycleStatus: "needs_organization" });
    db.importGlEntries([{ glDate: "2026-09-02", objectAccount: "647200 - Gen B&A~Cell Phone", amount: 200, purchaseOrder: "PO97003" }], 18, 26, "ADMIN", "t-rollup2.xlsx");
    raw.prepare("UPDATE gl_entries SET matched_po_id = ? WHERE purchase_order = 'PO97003'").run(poId);

    const res = await server.call("GET", `/api/admin/vendors/${vendorId}/po-gl-rollup`, { userId: "ADMIN" });
    assert.equal(res.body.poOpenTotal, 0, "a needs_organization PO never contributes to PO Open");
    assert.equal(res.body.glAppliedTotal, 200, "a real GL posting still counts even if the PO itself isn't Active");

    raw.prepare("DELETE FROM pos WHERE id = ?").run(poId);
    raw.prepare("DELETE FROM gl_entries WHERE purchase_order = 'PO97003'").run();
  });

  await t.test("a technician can't reach the rollup route", async () => {
    const res = await server.call("GET", `/api/admin/vendors/${vendorId}/po-gl-rollup`, { userId: "T1001" });
    assert.equal(res.status, 403);
  });

  await t.test("an unknown vendor 404s", async () => {
    const res = await server.call("GET", "/api/admin/vendors/999999/po-gl-rollup", { userId: "ADMIN" });
    assert.equal(res.status, 404);
  });

  raw.close();
});

// The redesigned onboarding behaviors: Welcome Email Sent as a real
// checkbox (not a case), per-form collection status separate from case
// approval status, the COI-only VPO Waiver sub-case, and the blank_invoice
// upload category bug fix.
test("vendors: welcome email checkbox, form status, and VPO Waiver", async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  const create = await server.call("POST", "/api/admin/vendors", { userId: "ADMIN", body: { name: "Redesign Test Vendor" } });
  const vendorId = create.body.id;

  await t.test("all 4 forms default to Not Requested, welcome email not yet sent", async () => {
    assert.equal(create.body.coiFormStatus, "not_requested");
    assert.equal(create.body.w9FormStatus, "not_requested");
    assert.equal(create.body.paymentFormStatus, "not_requested");
    assert.equal(create.body.blankInvoiceFormStatus, "not_requested");
    assert.equal(create.body.welcomeEmailSentAt, null);
  });

  await t.test("checking Welcome Email Sent advances all 4 Not Requested forms to Requested", async () => {
    const res = await server.call("PATCH", `/api/admin/vendors/${vendorId}/welcome-email`, { userId: "ADMIN", body: { sent: true } });
    assert.equal(res.status, 200);
    assert.ok(res.body.welcomeEmailSentAt);
    assert.equal(res.body.coiFormStatus, "requested");
    assert.equal(res.body.w9FormStatus, "requested");
    assert.equal(res.body.paymentFormStatus, "requested");
    assert.equal(res.body.blankInvoiceFormStatus, "requested");
  });

  await t.test("manually advancing COI past Requested is preserved when the checkbox is later cleared", async () => {
    await server.call("PATCH", `/api/admin/vendors/${vendorId}/form-status`, { userId: "ADMIN", body: { caseKey: "coi", formStatus: "received" } });
    const res = await server.call("PATCH", `/api/admin/vendors/${vendorId}/welcome-email`, { userId: "ADMIN", body: { sent: false } });
    assert.equal(res.status, 200);
    assert.equal(res.body.welcomeEmailSentAt, null, "clearing the checkbox only removes the sent date");
    assert.equal(res.body.coiFormStatus, "received", "clearing the checkbox never reverts a form's own progress");
    assert.equal(res.body.w9FormStatus, "requested", "the other 3 forms also stay exactly where they were");
  });

  await t.test("rejects an unknown caseKey or formStatus", async () => {
    const badKey = await server.call("PATCH", `/api/admin/vendors/${vendorId}/form-status`, { userId: "ADMIN", body: { caseKey: "vpo_waiver", formStatus: "received" } });
    assert.equal(badKey.status, 400);
    const badStatus = await server.call("PATCH", `/api/admin/vendors/${vendorId}/form-status`, { userId: "ADMIN", body: { caseKey: "coi", formStatus: "waived" } });
    assert.equal(badStatus.status, 400);
  });

  await t.test("marking Payment/ACH Not required excludes it from the approval-count denominator", async () => {
    await server.call("PATCH", `/api/admin/vendors/${vendorId}/form-status`, { userId: "ADMIN", body: { caseKey: "payment", formStatus: "not_required" } });
    await server.call("POST", `/api/admin/vendors/${vendorId}/requests`, { userId: "ADMIN", body: { requestType: "Onboarding - COI", status: "Approved" } });
    await server.call("POST", `/api/admin/vendors/${vendorId}/requests`, { userId: "ADMIN", body: { requestType: "Onboarding - W8/W9", status: "Approved" } });
    const res = await server.call("POST", `/api/admin/vendors/${vendorId}/requests`, { userId: "ADMIN", body: { requestType: "Onboarding - Blank Invoice", status: "Approved" } });
    assert.equal(res.status, 201);
    const vendor = await server.call("GET", "/api/admin/vendors", { userId: "ADMIN" });
    const v = vendor.body.find((x) => x.id === vendorId);
    // COI, W-9, Blank Invoice approved; Payment excluded (Not required) --
    // 3 of 3 required, so the parent should already be Ready for Toyota.
    assert.equal(v.parentStage, "ready_for_toyota");
  });

  await t.test(`"Waiting on VPO Waiver" is rejected for a non-COI case`, async () => {
    const res = await server.call("POST", `/api/admin/vendors/${vendorId}/requests`, {
      userId: "ADMIN",
      body: { requestType: "Onboarding - W8/W9", status: "Waiting on VPO Waiver" },
    });
    assert.equal(res.status, 400);
  });

  let coiRequestId;
  await t.test("setting COI to Waiting on VPO Waiver is accepted and moves the parent to Document review", async () => {
    const res = await server.call("POST", `/api/admin/vendors/${vendorId}/requests`, {
      userId: "ADMIN",
      body: { requestType: "Onboarding - COI", status: "Waiting on VPO Waiver", reviewNotesSelected: ["missing_coverage"] },
    });
    assert.equal(res.status, 201);
    coiRequestId = res.body[0].id;
    assert.deepEqual(res.body[0].reviewNotesSelected, ["missing_coverage"]);
    const vendor = await server.call("GET", "/api/admin/vendors", { userId: "ADMIN" });
    assert.equal(vendor.body.find((v) => v.id === vendorId).parentStage, "document_review");
  });

  await t.test("the VPO Waiver can only attach to the COI case", async () => {
    const list = await server.call("GET", `/api/admin/vendors/${vendorId}/requests`, { userId: "ADMIN" });
    const w9RequestId = list.body.find((r) => r.requestType === "Onboarding - W8/W9").id;
    const res = await server.call("PATCH", `/api/admin/vendors/${vendorId}/requests/${w9RequestId}/vpo-waiver`, {
      userId: "ADMIN",
      body: { reason: "limits" },
    });
    assert.equal(res.status, 400);
  });

  await t.test("approving the VPO Waiver never auto-approves COI", async () => {
    const res = await server.call("PATCH", `/api/admin/vendors/${vendorId}/requests/${coiRequestId}/vpo-waiver`, {
      userId: "ADMIN",
      body: { reason: "missing_coverage", caseNumber: "VPO-100", status: "approved", expirationDate: "2027-01-01" },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.status, "approved");

    const list = await server.call("GET", `/api/admin/vendors/${vendorId}/requests`, { userId: "ADMIN" });
    const coi = list.body.find((r) => r.id === coiRequestId);
    assert.equal(coi.status, "Waiting on VPO Waiver", "COI's own status is untouched by the waiver's approval");
    assert.equal(coi.vpoWaiver.status, "approved");

    const vendor = await server.call("GET", "/api/admin/vendors", { userId: "ADMIN" });
    const v = vendor.body.find((x) => x.id === vendorId);
    assert.equal(v.parentStage, "document_review", "a pending/approved waiver alone never clears the COI case or advances the parent");
  });

  await t.test("marking COI itself Approved is still required, and then the parent reaches Ready for Toyota", async () => {
    const res = await server.call("PATCH", `/api/admin/vendors/${vendorId}/requests/${coiRequestId}`, {
      userId: "ADMIN",
      body: { requestType: "Onboarding - COI", status: "Approved" },
    });
    assert.equal(res.status, 200);
    const vendor = await server.call("GET", "/api/admin/vendors", { userId: "ADMIN" });
    assert.equal(vendor.body.find((v) => v.id === vendorId).parentStage, "ready_for_toyota");
  });
});

test("vendors: blank_invoice is an accepted upload category (files.js whitelist fix)", async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  const create = await server.call("POST", "/api/admin/vendors", { userId: "ADMIN", body: { name: "Blank Invoice Upload Co" } });
  const vendorId = create.body.id;

  await t.test("uploading a blank_invoice document for a vendor succeeds", async () => {
    const res = await server.upload("/api/files", {
      userId: "ADMIN",
      fields: { relatedType: "vendor", relatedId: String(vendorId), category: "blank_invoice" },
      fileName: "blank-invoice.pdf",
    });
    assert.equal(res.status, 201);
    assert.equal(res.body.category, "blank_invoice");
  });
});

test("vendors: Invoice History rolls up reconciled GL lines by vendor", async (t) => {
  const server = await startServer();
  t.after(() => server.close());
  let vendorId;

  await t.test("setup: a vendor", async () => {
    const res = await server.call("POST", "/api/admin/vendors", { userId: "ADMIN", body: { name: "Invoice History Co" } });
    assert.equal(res.status, 201);
    vendorId = res.body.id;
  });

  await t.test("a technician cannot read invoice history", async () => {
    const res = await server.call("GET", `/api/admin/vendors/${vendorId}/invoice-history`, { userId: "T1001" });
    assert.equal(res.status, 403);
  });

  await t.test("404s for an unknown vendor", async () => {
    const res = await server.call("GET", "/api/admin/vendors/999999/invoice-history", { userId: "ADMIN" });
    assert.equal(res.status, 404);
  });

  await t.test("empty before any GL activity is reconciled to this vendor", async () => {
    const res = await server.call("GET", `/api/admin/vendors/${vendorId}/invoice-history`, { userId: "ADMIN" });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, []);
  });

  await t.test("a GL line matched to this vendor's PO shows up, even without an invoice date", async () => {
    const raw = new DatabaseSync(process.env.LABOR_DB_PATH);
    const now = new Date().toISOString();
    const poResult = raw
      .prepare(
        `INSERT INTO pos (composite_key, po_number, wom_number, vendor_id, lifecycle_status, first_imported_at, last_seen_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?)`
      )
      .run("invoice-history-po-1", "1005001", "WOM-IH-1", vendorId, now, now, now, now);
    const poId = Number(poResult.lastInsertRowid);
    // No invoice_date on this line -- still real evidence of a GL hit against this vendor.
    raw.prepare("INSERT INTO gl_entries (matched_po_id, amount, gl_date, created_at) VALUES (?, ?, ?, ?)").run(poId, 275.5, "2026-09-10", now);
    raw.close();

    const res = await server.call("GET", `/api/admin/vendors/${vendorId}/invoice-history`, { userId: "ADMIN" });
    assert.equal(res.status, 200);
    assert.equal(res.body.length, 1);
    assert.equal(res.body[0].amount, 275.5);
    assert.equal(res.body[0].invoiceDate, null);
    assert.equal(res.body[0].glDate, "2026-09-10");
    assert.equal(res.body[0].poNumber, "1005001");
    assert.equal(res.body[0].womNumber, "WOM-IH-1");
  });

  await t.test("a later-dated invoice line sorts first (newest first, invoice date preferred over GL date)", async () => {
    const raw = new DatabaseSync(process.env.LABOR_DB_PATH);
    const now = new Date().toISOString();
    const poResult = raw
      .prepare(
        `INSERT INTO pos (composite_key, po_number, wom_number, vendor_id, lifecycle_status, first_imported_at, last_seen_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?)`
      )
      .run("invoice-history-po-2", "1005002", "WOM-IH-2", vendorId, now, now, now, now);
    const poId = Number(poResult.lastInsertRowid);
    raw
      .prepare("INSERT INTO gl_entries (matched_po_id, amount, gl_date, invoice_date, supplier_invoice_number, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(poId, 500, "2026-09-10", "2026-10-01", "INV-9001", now);
    raw.close();

    const res = await server.call("GET", `/api/admin/vendors/${vendorId}/invoice-history`, { userId: "ADMIN" });
    assert.equal(res.status, 200);
    assert.equal(res.body.length, 2);
    assert.equal(res.body[0].supplierInvoiceNumber, "INV-9001", "the Oct 1 invoice date sorts ahead of the Sep 10 GL-date-only line");
    assert.equal(res.body[0].poNumber, "1005002");
  });

  await t.test("a GL line matched to a different vendor's PO never appears here", async () => {
    const other = await server.call("POST", "/api/admin/vendors", { userId: "ADMIN", body: { name: "Other Vendor Co" } });
    const raw = new DatabaseSync(process.env.LABOR_DB_PATH);
    const now = new Date().toISOString();
    const poResult = raw
      .prepare(
        `INSERT INTO pos (composite_key, po_number, vendor_id, lifecycle_status, first_imported_at, last_seen_at, created_at, updated_at)
         VALUES (?, ?, ?, 'active', ?, ?, ?, ?)`
      )
      .run("invoice-history-po-other", "1005003", other.body.id, now, now, now, now);
    const poId = Number(poResult.lastInsertRowid);
    raw.prepare("INSERT INTO gl_entries (matched_po_id, amount, gl_date, created_at) VALUES (?, ?, ?, ?)").run(poId, 999, "2026-09-10", now);
    raw.close();

    const res = await server.call("GET", `/api/admin/vendors/${vendorId}/invoice-history`, { userId: "ADMIN" });
    assert.equal(res.body.length, 2, "still just this vendor's two lines -- the other vendor's GL hit is excluded");
  });
});

test("vendors: merging a duplicate moves every real record onto the kept vendor, backfills only blank fields, and removes the duplicate", async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  const primaryRes = await server.call("POST", "/api/admin/vendors", {
    userId: "ADMIN",
    body: { name: "Southland Industries", phone: "(513) 555-0100", notes: "Primary's own note." },
  });
  const primary = primaryRes.body;

  const dupRes = await server.call("POST", "/api/admin/vendors", {
    userId: "ADMIN",
    body: {
      name: "Southland Industries Inc",
      jdeVendorNumber: "7788990",
      phone: "(999) 555-0199", // should NOT overwrite primary's own phone
      email: "ap@southland.test", // primary has none -- should backfill
      companyAddress: "456 Oak Ave, Dayton OH",
      notes: "Duplicate's own note.",
    },
  });
  const duplicate = dupRes.body;

  // Attach a real record of every kind the merge needs to move.
  const raw = new DatabaseSync(process.env.LABOR_DB_PATH);
  const now = new Date().toISOString();
  raw
    .prepare(
      `INSERT INTO pos (composite_key, po_number, vendor_id, lifecycle_status, first_imported_at, last_seen_at, created_at, updated_at)
       VALUES (?, ?, ?, 'active', ?, ?, ?, ?)`
    )
    .run("merge-test-po", "9001", duplicate.id, now, now, now, now);
  raw
    .prepare("INSERT INTO woms (code, description, status, vendor_id) VALUES (?, ?, 'open', ?)")
    .run("WOM-MERGE-1", "Merge test job", duplicate.id);
  raw
    .prepare(
      `INSERT INTO coi_document_reviews (file_id, vendor_id, status, extracted_text, checklist_json, created_at)
       VALUES (?, ?, 'pending', '', '[]', ?)`
    )
    .run("merge-test-file", duplicate.id, now);
  raw
    .prepare(
      `INSERT INTO time_log_entries (admin_id, category, started_at, related_vendor_id, created_at)
       VALUES (?, 'vendor_visit', ?, ?, ?)`
    )
    .run("ADMIN", now, duplicate.id, now);
  raw.close();

  const taskRes = await server.call("POST", "/api/tasks", {
    userId: "ADMIN",
    body: { title: "Follow up with duplicate", relatedVendorId: duplicate.id },
  });
  assert.equal(taskRes.status, 201);

  const caseRes = await server.call("POST", `/api/admin/vendors/${duplicate.id}/requests`, {
    userId: "ADMIN",
    body: { requestType: "Onboarding - COI", referenceNumber: "SE-DUP-1", status: "Case started" },
  });
  assert.equal(caseRes.status, 201);

  const remarkRes = await server.call("POST", `/api/admin/vendors/${duplicate.id}/remarks`, {
    userId: "ADMIN",
    body: { body: "A remark logged against the duplicate." },
  });
  assert.equal(remarkRes.status, 201);

  const upload = await server.upload("/api/files", {
    userId: "ADMIN",
    fields: { relatedType: "vendor", relatedId: String(duplicate.id), category: "coi" },
    fileName: "dup-file.pdf",
    fileContent: "pretend pdf bytes",
  });
  assert.equal(upload.status, 201);

  await t.test("a technician can't merge vendors", async () => {
    const res = await server.call("POST", `/api/admin/vendors/${primary.id}/merge`, {
      userId: "T1001",
      body: { duplicateVendorId: duplicate.id },
    });
    assert.equal(res.status, 403);
  });

  await t.test("can't merge a vendor into itself", async () => {
    const res = await server.call("POST", `/api/admin/vendors/${primary.id}/merge`, {
      userId: "ADMIN",
      body: { duplicateVendorId: primary.id },
    });
    assert.equal(res.status, 400);
  });

  await t.test("a bogus duplicateVendorId is rejected", async () => {
    const res = await server.call("POST", `/api/admin/vendors/${primary.id}/merge`, {
      userId: "ADMIN",
      body: { duplicateVendorId: 999999 },
    });
    assert.equal(res.status, 400);
  });

  let merged;
  await t.test("merging succeeds and backfills only blank fields", async () => {
    const res = await server.call("POST", `/api/admin/vendors/${primary.id}/merge`, {
      userId: "ADMIN",
      body: { duplicateVendorId: duplicate.id },
    });
    assert.equal(res.status, 200);
    merged = res.body;
    assert.equal(merged.phone, "(513) 555-0100", "primary's own phone must survive, not the duplicate's");
    assert.equal(merged.email, "ap@southland.test", "blank email backfilled from the duplicate");
    assert.equal(merged.jdeVendorNumber, "7788990", "blank JDE # backfilled from the duplicate");
    assert.equal(merged.companyAddress, "456 Oak Ave, Dayton OH", "blank company address backfilled");
    assert.ok(merged.notes.includes("Primary's own note."), "primary's own notes preserved");
    assert.ok(merged.notes.includes("Duplicate's own note."), "duplicate's notes appended, not dropped");
  });

  await t.test("the duplicate vendor is gone", async () => {
    const list = await server.call("GET", "/api/admin/vendors", { userId: "ADMIN" });
    assert.ok(!list.body.some((v) => v.id === duplicate.id));
  });

  await t.test("the PO and WOM now point at the primary vendor", async () => {
    const po = await server.call("GET", "/api/admin/pos?lifecycleStatus=active", { userId: "ADMIN" });
    const movedPo = po.body.find((p) => p.poNumber === "9001");
    assert.ok(movedPo);
    assert.equal(movedPo.vendorId, primary.id);

    const woms = await server.call("GET", "/api/woms", { userId: "ADMIN" });
    const movedWom = woms.body.find((w) => w.code === "WOM-MERGE-1");
    assert.ok(movedWom);
    assert.equal(movedWom.vendorId, primary.id);
  });

  await t.test("the task now points at the primary vendor", async () => {
    const tasks = await server.call("GET", `/api/tasks?view=unassigned&vendor=${primary.id}`, { userId: "ADMIN" });
    assert.ok(tasks.body.some((t2) => t2.title === "Follow up with duplicate"));
  });

  await t.test("the onboarding case moved and the primary's own compliance tracking picked it up", async () => {
    const requests = await server.call("GET", `/api/admin/vendors/${primary.id}/requests`, { userId: "ADMIN" });
    assert.ok(requests.body.some((r) => r.referenceNumber === "SE-DUP-1"));
  });

  await t.test("the duplicate's remark moved, and a new remark records the merge itself", async () => {
    const remarks = await server.call("GET", `/api/admin/vendors/${primary.id}/remarks`, { userId: "ADMIN" });
    assert.ok(remarks.body.some((r) => r.body === "A remark logged against the duplicate."));
    assert.ok(remarks.body.some((r) => r.body.includes("Merged duplicate vendor profile")));
  });

  await t.test("the duplicate's uploaded file moved to the primary", async () => {
    const files = await server.call("GET", `/api/files?relatedType=vendor&relatedId=${primary.id}`, { userId: "ADMIN" });
    assert.ok(files.body.some((f) => f.originalName === "dup-file.pdf"));
  });

  await t.test("the COI review and time-log entry moved too (raw-checked -- no list route exists for either by vendor alone)", async () => {
    const rawCheck = new DatabaseSync(process.env.LABOR_DB_PATH);
    const review = rawCheck.prepare("SELECT vendor_id FROM coi_document_reviews WHERE file_id = ?").get("merge-test-file");
    assert.equal(review.vendor_id, primary.id);
    const entry = rawCheck.prepare("SELECT related_vendor_id FROM time_log_entries WHERE admin_id = 'ADMIN' AND category = 'vendor_visit'").get();
    assert.equal(entry.related_vendor_id, primary.id);
    rawCheck.close();
  });

  await t.test("an audit entry records the merge", async () => {
    const audit = await server.call("GET", "/api/audit", { userId: "ADMIN" });
    assert.ok(audit.body.some((e) => e.action === "VENDORS_MERGED" && e.details.includes("Southland Industries")));
  });
});

test("vendors: companyAddress and billToAddress persist and survive unrelated saves", async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  const created = await server.call("POST", "/api/admin/vendors", {
    userId: "ADMIN",
    body: { name: "Addressed Co", companyAddress: "123 Main St, Springfield IL 62704" },
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.companyAddress, "123 Main St, Springfield IL 62704");
  assert.equal(created.body.billToAddress, "", "defaults to empty, not null, when never set");
  const vendorId = created.body.id;

  const withBillTo = await server.call("PATCH", `/api/admin/vendors/${vendorId}`, {
    userId: "ADMIN",
    body: { name: "Addressed Co", companyAddress: "123 Main St, Springfield IL 62704", billToAddress: "PO Box 55, Chicago IL 60601" },
  });
  assert.equal(withBillTo.status, 200);
  assert.equal(withBillTo.body.billToAddress, "PO Box 55, Chicago IL 60601");

  // An unrelated edit through the same PATCH route (e.g. just changing the
  // phone number) must echo both addresses back unchanged -- updateVendor
  // rewrites the whole row on every save, so any caller that forgets to
  // resend these would silently blank them.
  const unrelatedEdit = await server.call("PATCH", `/api/admin/vendors/${vendorId}`, {
    userId: "ADMIN",
    body: {
      name: "Addressed Co",
      companyAddress: "123 Main St, Springfield IL 62704",
      billToAddress: "PO Box 55, Chicago IL 60601",
      phone: "555-0100",
    },
  });
  assert.equal(unrelatedEdit.status, 200);
  assert.equal(unrelatedEdit.body.companyAddress, "123 Main St, Springfield IL 62704");
  assert.equal(unrelatedEdit.body.billToAddress, "PO Box 55, Chicago IL 60601");
  assert.equal(unrelatedEdit.body.phone, "555-0100");
});

test("vendors: a case tracks which admin logged/last touched it, for the Onboarding board's mine-vs-all filter", async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  const vendor = (await server.call("POST", "/api/admin/vendors", { userId: "ADMIN", body: { name: "Ownership Test Co" } })).body;

  await t.test("logging a case captures who logged it, immediately -- not just on a later edit", async () => {
    const res = await server.call("POST", `/api/admin/vendors/${vendor.id}/requests`, {
      userId: "ADMIN",
      body: { requestType: "Onboarding - COI", referenceNumber: "REF-1", status: "In review" },
    });
    assert.equal(res.status, 201);
    const coiRequest = res.body.find((r) => r.requestType === "Onboarding - COI");
    assert.equal(coiRequest.updatedBy, "ADMIN");
  });

  await t.test("the bulk onboarding case-summary endpoint (what the board's mine/all filter reads) carries it too", async () => {
    const res = await server.call("GET", "/api/admin/vendors/onboarding/case-summary", { userId: "ADMIN" });
    assert.equal(res.status, 200);
    assert.equal(res.body.summaries[vendor.id].coi.updatedBy, "ADMIN");
  });
});

test("vendors: a Payment Details case captures a contact phone number, scoped to that case type only", async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  const vendor = (await server.call("POST", "/api/admin/vendors", { userId: "ADMIN", body: { name: "Payment Phone Co" } })).body;

  const createRes = await server.call("POST", `/api/admin/vendors/${vendor.id}/requests`, {
    userId: "ADMIN",
    body: { requestType: "Onboarding - Payment Details", status: "In review", paymentContactPhone: "555-0123" },
  });
  assert.equal(createRes.status, 201);
  const paymentCase = createRes.body.find((r) => r.requestType === "Onboarding - Payment Details");
  assert.equal(paymentCase.paymentContactPhone, "555-0123");

  const listRes = await server.call("GET", `/api/admin/vendors/${vendor.id}/requests`, { userId: "ADMIN" });
  assert.equal(listRes.body.find((r) => r.requestType === "Onboarding - Payment Details").paymentContactPhone, "555-0123");

  const updateRes = await server.call("PATCH", `/api/admin/vendors/${vendor.id}/requests/${paymentCase.id}`, {
    userId: "ADMIN",
    body: { requestType: "Onboarding - Payment Details", status: "Approved", paymentContactPhone: "555-9999" },
  });
  assert.equal(updateRes.status, 200);
  assert.equal(updateRes.body.find((r) => r.requestType === "Onboarding - Payment Details").paymentContactPhone, "555-9999");

  // A phone number posted on a different case type is simply ignored --
  // this is a Payment-specific field, same scoping as COI's own
  // policy#/carrier fields never landing on a W-9 case.
  const coiRes = await server.call("POST", `/api/admin/vendors/${vendor.id}/requests`, {
    userId: "ADMIN",
    body: { requestType: "Onboarding - COI", status: "In review", paymentContactPhone: "555-0000" },
  });
  const coiCase = coiRes.body.find((r) => r.requestType === "Onboarding - COI");
  assert.equal(coiCase.paymentContactPhone, "", "paymentContactPhone should never land on a non-Payment case");
});

test("vendors: audit-history is scoped to one vendor and tags case-specific entries", async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  const vendorA = (await server.call("POST", "/api/admin/vendors", { userId: "ADMIN", body: { name: "History Vendor A" } })).body;
  const vendorB = (await server.call("POST", "/api/admin/vendors", { userId: "ADMIN", body: { name: "History Vendor B" } })).body;

  await server.call("POST", `/api/admin/vendors/${vendorA.id}/requests`, {
    userId: "ADMIN",
    body: { requestType: "Onboarding - COI", referenceNumber: "REF-1", status: "In review" },
  });
  await server.call("POST", `/api/admin/vendors/${vendorA.id}/deny`, { userId: "ADMIN", body: { category: "payment_ach", reason: "bad ACH form" } });

  await t.test("a technician cannot read it", async () => {
    const res = await server.call("GET", `/api/admin/vendors/${vendorA.id}/audit-history`, { userId: "T1001" });
    assert.equal(res.status, 403);
  });

  await t.test("only this vendor's own entries come back, newest first, with case-specific entries tagged", async () => {
    const res = await server.call("GET", `/api/admin/vendors/${vendorA.id}/audit-history`, { userId: "ADMIN" });
    assert.equal(res.status, 200);
    const actions = res.body.map((e) => e.action);
    // Logging a COI case also moves the vendor not_started -> in_progress,
    // which gets its own "(case update)" stage-change entry in addition to
    // the later explicit deny -- both land under the same action type.
    assert.deepEqual(actions, [
      "VENDOR_ONBOARDING_STAGE_CHANGED",
      "VENDOR_ONBOARDING_STAGE_CHANGED",
      "VENDOR_REQUEST_ADDED",
      "VENDOR_CREATED",
    ]);
    assert.ok(res.body.every((e) => !e.details.includes("History Vendor B")), "no cross-talk from the other vendor's own activity");
    const caseEntry = res.body.find((e) => e.action === "VENDOR_REQUEST_ADDED");
    assert.equal(caseEntry.caseType, "coi", "tagged so the UI can jump straight to the matching case pill");
    const denyEntry = res.body.find((e) => e.details.includes("denied"));
    assert.equal(denyEntry.caseType, "", "a vendor-level action (not about one specific case) carries no case tag");
    assert.match(denyEntry.details, /Payment Details \(ACH\)/);
  });

  await t.test("vendor B's history has only its own creation -- vendor A's activity never leaked in", async () => {
    const res = await server.call("GET", `/api/admin/vendors/${vendorB.id}/audit-history`, { userId: "ADMIN" });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.map((e) => e.action), ["VENDOR_CREATED"]);
  });
});

test("vendors: parent company / branches (Tecta-style vendor families)", async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  const national = (await server.call("POST", "/api/admin/vendors", { userId: "ADMIN", body: { name: "Tecta America National" } })).body;
  assert.equal(national.parentVendorId, null, "a plain new vendor has no parent by default");

  let cincinnati;
  await t.test("a branch can be created pointing at the national account as its parent", async () => {
    const res = await server.call("POST", "/api/admin/vendors", {
      userId: "ADMIN",
      body: { name: "Tecta America Zero Company LLC", parentVendorId: national.id },
    });
    assert.equal(res.status, 201);
    assert.equal(res.body.parentVendorId, national.id);
    cincinnati = res.body;
  });

  await t.test("a vendor can't be its own parent", async () => {
    const res = await server.call("PATCH", `/api/admin/vendors/${national.id}`, {
      userId: "ADMIN",
      body: { name: national.name, parentVendorId: national.id },
    });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /own parent/);
  });

  await t.test("parentVendorId must point at a real vendor", async () => {
    const res = await server.call("PATCH", `/api/admin/vendors/${national.id}`, {
      userId: "ADMIN",
      body: { name: national.name, parentVendorId: 999999 },
    });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /real vendor/);
  });

  await t.test("no multi-level chains -- a branch can't itself become a parent", async () => {
    const thirdVendor = (await server.call("POST", "/api/admin/vendors", { userId: "ADMIN", body: { name: "Another Branch Co" } })).body;
    const res = await server.call("PATCH", `/api/admin/vendors/${thirdVendor.id}`, {
      userId: "ADMIN",
      body: { name: thirdVendor.name, parentVendorId: cincinnati.id },
    });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /itself a branch/);
  });

  await t.test("an unrelated edit through PATCH preserves parentVendorId unless explicitly changed", async () => {
    const res = await server.call("PATCH", `/api/admin/vendors/${cincinnati.id}`, {
      userId: "ADMIN",
      body: { name: cincinnati.name, phone: "555-0123" },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.parentVendorId, national.id, "still points at the national account");
    assert.equal(res.body.phone, "555-0123");
  });

  await t.test("explicitly clearing parentVendorId (null) unlinks the branch", async () => {
    const res = await server.call("PATCH", `/api/admin/vendors/${cincinnati.id}`, {
      userId: "ADMIN",
      body: { name: cincinnati.name, parentVendorId: null },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.parentVendorId, null);
  });
});
