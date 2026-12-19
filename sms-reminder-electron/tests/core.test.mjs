import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as model from "../shared/model.mjs";
import serviceModule from "../lib/service.cjs";
import bridgeModule from "../lib/bridge.cjs";
import storeModule from "../lib/store.cjs";
const { SmsService } = serviceModule,
  { Bridge } = bridgeModule,
  { Store } = storeModule;
const cases = [];
const test = (name, fn) => cases.push({ name, fn });
const row = (id = 1, extra = {}) => ({
  AptNum: id,
  PatNum: id + 100,
  FName: "Alex",
  LName: "Demo",
  WirelessPhone: "(281) 555-1000",
  AptDateTime: "2026-10-12 09:30:00",
  Gender: 0,
  Language: "English",
  ...extra,
});
function fixture(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "luk-electron-test-"));
  const store = new Store(dir, {
    ...model.DEFAULTS,
    api_token: "test-only-token",
    ...options.config,
  });
  const events = [],
    native = [],
    requests = [];
  const bridge = {
    async request(method, route, params, body) {
      requests.push({ method, route, params, body });
      if (options.request) return options.request(method, route, params, body);
      return {};
    },
  };
  const windows = {
    async run(payload) {
      native.push(payload);
      if (options.native) return options.native(payload);
      return { ok: true };
    },
  };
  const service = new SmsService({
    store,
    bridge,
    windows,
    model,
    machine: options.machine || "R5",
    emit: (e) => events.push(e),
    demo: options.demo || false,
    bookingSmsAvailable: options.bookingSmsAvailable ?? true,
    bookingSmsIdle: options.bookingSmsIdle ?? (() => true),
  });
  service.library = {
    templates: {
      appointment: {
        US: "Hello {first_name}, {relative_day} at {time_lower}.",
        "6M RECALL - EN": "6M Recall {first_name}",
      },
      manual_appointment: { US: "Hi {first_name}, your appointment is {date} at {time}." },
      booking_confirmation: { US: "{clinic_name}: Your appointment is confirmed for {date} at {time} Central Time." },
      recall: { US: "Recall {first_name}" },
      treatment: { US: "Treatment {first_name}" },
      holiday_birthday: { US_HOLIDAY: "Happy {holiday_name}" },
      review_google: { US: "Review {review_link}" },
    },
    countries: {},
  };
  return {
    service,
    store,
    events,
    native,
    requests,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
async function using(options, fn) {
  const f = fixture(options);
  try {
    await fn(f);
  } finally {
    f.cleanup();
  }
}
test("manual upcoming reminder selects one appointment, rechecks it, and logs only after staff confirmation", async () => {
  const patNum = 101;
  const appointments = [
    row(1, { PatNum: patNum, AptDateTime: "2099-01-02 09:00:00" }),
    row(2, { PatNum: patNum, AptDateTime: "2099-01-05 15:30:00" }),
  ];
  let current = appointments[1];
  await using({
    request(method, route, params) {
      if (route === "/api/admin/appointments") {
        assert.equal(params.patNum, patNum);
        assert.equal(params.upcoming, "1");
        return { upcoming: true, appointments: params.aptNum ? [current].filter(Boolean) : appointments };
      }
      assert.equal(route, "/api/sms-reminders/patient-log");
      assert.equal(method, "POST");
      return {};
    },
  }, async ({ service, native, requests }) => {
    assert.equal((await service.upcomingAppointments(patNum)).length, 2);
    const selection = { patNum, aptNum: 2, dateTime: current.AptDateTime, templateKey: "US" };
    const preview = await service.previewUpcoming(selection);
    assert.match(preview.message, /01\/05\/2099 at 3:30 PM/);
    assert.equal(native.length, 0);

    current = { ...appointments[1], AptDateTime: "2099-01-05 16:15:00" };
    await assert.rejects(service.compose(preview.row, "manual_appointment", true, false, preview), /appointment has changed/i);
    current = { ...appointments[1], WirelessPhone: "2815550102" };
    await assert.rejects(service.compose(preview.row, "manual_appointment", true, false, preview), /phone number or message has changed/i);
    current = null;
    await assert.rejects(service.compose(preview.row, "manual_appointment", true, false, preview), /no longer upcoming/i);
    current = { ...appointments[1], WirelessPhone: "", HmPhone: "2815550102" };
    await assert.rejects(service.previewUpcoming(selection), /no valid Wireless phone/i);
    assert.equal(native.length, 0);

    current = appointments[1];
    const draft = await service.compose(preview.row, "manual_appointment", true, false, preview);
    assert.equal(native.length, 1);
    assert.equal(native[0].mode, "draft");
    assert.equal(native[0].message, preview.message);
    assert.equal(requests.filter(r => r.method === "POST").length, 0);
    await service.confirmDraft(draft.id, true);
    assert.equal(requests.at(-1).route, "/api/sms-reminders/patient-log");
    assert.equal(requests.at(-1).body.message, preview.message);
    assert.equal(model.pickTemplate(service.library.templates, current, "appointment"), "US");
  });
});
test("manual upcoming reminders reject a Bridge that cannot filter upcoming appointments", async () => {
  await using({ request: () => ({ appointments: [row()] }) }, async ({ service }) => {
    await assert.rejects(service.upcomingAppointments(101), /Update SERVER Bridge/);
  });
});
test("upcoming preview accepts existing appointment templates and rejects incompatible fixed days", async () => {
  const appointment = row(2, { PatNum: 101, AptDateTime: "2099-01-05 15:30:00" });
  const options = { request: (_method, route) => {
    assert.equal(route, "/api/admin/appointments");
    return { upcoming: true, appointments: [appointment] };
  } };
  await using(options, async ({ service, native }) => {
    service.library.templates.appointment.VI = "Hẹn {first_name} {relative_day_vi}, {date_full} lúc {time_lower}.";
    service.library.templates.appointment.US_TODAY = "Your appointment today, {date} at {time}.";
    service.library.templates.appointment["SPANISH-ADMIN"] = "Su cita de mañana. {relative_day_es}, {date} a las {time}.";
    const selection = { patNum: 101, aptNum: 2, dateTime: appointment.AptDateTime, templateCategory: "appointment" };
    await assert.rejects(service.previewUpcoming({ ...selection, templateKey: "US_TODAY" }), /Only for appointments today/);
    await assert.rejects(service.previewUpcoming({ ...selection, templateKey: "SPANISH-ADMIN" }), /Only for appointments tomorrow/);
    const preview = await service.previewUpcoming({ ...selection, templateKey: "VI" });
    assert.match(preview.message, /01\/05\/2099 lúc 3:30 pm/i);
    assert.equal(preview.row._TemplateCategory, "appointment");
    await service.compose(preview.row, "manual_appointment", true, false, preview);
    assert.equal(native[0].message, preview.message);
    assert.equal(model.upcomingTemplateIssue("Your appointment today {date} at {time}", "US_TODAY", "2099-01-05", "2099-01-05"), "");
    assert.equal(model.upcomingTemplateIssue("Su cita de mañana {date} {time}", "ES", "2099-01-05", "2099-01-04"), "");
  });
});
test("the R5 worker submits the booked date and time and retries only a lost status update", async () => {
  let claims = 0, resultAttempts = 0;
  const job = { AptNum: 91, AptDateTime: "2099-01-05 15:30:00", Phone: "2815550100", token: "claim-91" };
  await using({
    config: { booking_sms_worker: true },
    request(method, route, _params, body) {
      if (route === "/api/sms-templates")
        return { templates: { booking_confirmation: { US: "Updated confirmation for {date} at {time} Central Time." } } };
      if (route.endsWith("/claim")) return { job: ++claims === 1 ? job : null };
      assert.equal(route, "/api/booking-sms/result");
      assert.deepEqual(body, { token: job.token, status: "submitted" });
      if (++resultAttempts === 1) throw new Error("connection lost after sending");
      return { status: body.status };
    },
    native: () => ({ status: "submitted" }),
  }, async ({ service, store, native }) => {
    await service.tick();
    assert.equal(native.length, 1);
    assert.equal(native[0].bookingConfirmation, true);
    assert.equal(native[0].mode, "send");
    assert.equal(native[0].phone, job.Phone);
    assert.match(native[0].message, /01\/05\/2099 at 3:30 PM Central Time/);
    assert.match(native[0].message, /^Updated confirmation/);
    assert.deepEqual(store.state.bookingSmsResult, { token: job.token, status: "submitted" });
    service.bookingPollAfter = 0;
    await service.tick();
    assert.equal(native.length, 1);
    assert.equal(resultAttempts, 2);
    assert.equal(store.state.bookingSmsResult, null);
  });
});
test("booking SMS pauses during a staff draft and leaves uncertain Phone Link attempts for review", async () => {
  const job = { AptNum: 92, AptDateTime: "2099-01-05 15:30:00", Phone: "2815550100", token: "claim-92" };
  const options = {
    config: { booking_sms_worker: true },
    request: (_method, route) => route === "/api/sms-templates"
      ? { templates: { booking_confirmation: { US: "{date} {time}" } } }
      : route.endsWith("/claim") ? { job } : {},
    native: () => { throw new Error("Phone Link confirmation timed out"); },
  };
  await using(options, async ({ service, store, requests, native }) => {
    store.state.pendingDraft = { id: "manual" };
    await service.tick();
    assert.equal(requests.length, 0);
    store.state.pendingDraft = null;
    await service.tick();
    assert.equal(native.length, 1);
    assert.deepEqual(requests.at(-1).body, { token: job.token, status: "needs-review" });
  });
  for (const variant of [{ demo: true }, { machine: "FD2" }, { bookingSmsAvailable: false }]) {
    await using({ ...options, ...variant }, async ({ service, requests }) => {
      await service.tick();
      assert.equal(requests.length, 0);
    });
  }
});
test("online booking uses the saved patient language template and validates placeholders", async () => {
  const job = { AptNum: 93, PatNum: 101, FName: "Alex", Language: "Spanish", AptDateTime: "2099-01-05 15:30:00", Phone: "2815550100", token: "claim-93" };
  const templates = { booking_confirmation: { US: "{date} {time}", ES: "Hola {first_name}, cita confirmada {date} a las {time}." } };
  await using({
    config: { booking_sms_worker: true },
    request: (_method, route) => route === "/api/sms-templates" ? { templates } : route.endsWith("/claim") ? { job } : {},
    native: () => ({ status: "submitted" }),
  }, async ({ service, native }) => {
    await service.tick();
    assert.equal(native[0].message, "Hola Alex, cita confirmada 01/05/2099 a las 3:30 PM.");
    assert.match(model.bookingConfirmationTemplateIssue("{date} {time} {password}",), /Unsupported/);
    assert.match(model.bookingConfirmationTemplateIssue("Your appointment is confirmed."), /date and time/);
  });
});
test("booking waits for desktop idle and releases only proven pre-message focus failures", async () => {
  const job = { AptNum: 94, AptDateTime: "2099-01-05 15:30:00", Phone: "2815550100", token: "claim-94" };
  let idle = false;
  await using({
    config: { booking_sms_worker: true },
    bookingSmsIdle: () => idle,
    request: (_method, route) => route === "/api/sms-templates"
      ? { templates: { booking_confirmation: { US: "{date} {time}" } } }
      : route.endsWith("/claim") ? { job } : {},
    native: () => { throw Object.assign(new Error("Focus moved outside Phone Link before message entry"), { safeToRetryBooking: true }); },
  }, async ({ service, requests, native }) => {
    await service.tick();
    assert.equal(requests.length, 0);
    idle = true;
    await service.tick();
    assert.equal(native.length, 1);
    assert.deepEqual(requests.at(-1).body, { token: job.token, status: "retry-wait" });
  });
});

test("booking worker cannot take Phone Link from daily reminders or six-month Recall", async () => {
  const events = [];
  const options = {
    config: { booking_sms_worker: true, scheduled_send_time: "11:00" },
    bookingSmsIdle: () => true,
    request: (_method, route) => {
      if (route === "/api/sms-templates") return { templates: { booking_confirmation: { US: "{date} {time}" } } };
      if (route.endsWith("/claim")) { events.push("booking"); return { job: null }; }
      throw new Error("Unexpected booking request");
    }
  };
  await using(options, async ({ service }) => {
    service.monitoring = service.recallMonitoring = true;
    service.load = async () => ({ rows: ["daily"] });
    service.loadDailyRecall = async () => ["recall"];
    service.send = async rows => {
      assert.equal(service.monitorBusy, true);
      await service.pollBookingSms();
      events.push(rows[0]);
    };
    await service.tick(new Date("2099-01-05T16:59:00Z"));
    assert.deepEqual(events, []);
    await service.tick(new Date("2099-01-05T17:00:00Z"));
    assert.deepEqual(events, ["daily", "daily", "recall", "booking"]);
  });
});
test("clinic clock follows Houston DST instead of the Mac/Windows host zone", () => {
  assert.deepEqual(model.clinicClock(new Date("2026-07-10T16:00:00Z")), {
    date: "2026-07-10",
    time: "11:00",
    minutes: 660,
  });
  assert.equal(
    model.clinicClock(new Date("2026-12-10T17:00:00Z")).time,
    "11:00",
  );
});
test("dates cross month/year boundaries without DST drift", () => {
  assert.equal(model.addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(model.addDays("2026-03-07", 8), "2026-03-15");
});
test("Wireless only: work and home numbers do not become SMS targets", () => {
  assert.equal(
    model.phoneFor({ HmPhone: "123", WkPhone: "456", Phone: "456" }),
    "",
  );
  assert.equal(
    model.phoneFor({ _AllowManualPhoneTarget: true, Phone: "789" }),
    "789",
  );
});
test("language and campaign templates preserve US/VI/ES choices", () => {
  const templates = {
    appointment: { US: "", VI: "", ES: "" },
    holiday_birthday: { VI_BIRTHDAY: "", VI_HOLIDAY: "" },
  };
  assert.equal(model.pickTemplate(templates, { Language: "Vietnamese" }), "VI");
  assert.equal(model.pickTemplate(templates, { Language: "español" }), "ES");
  assert.equal(
    model.pickTemplate(
      templates,
      { Language: "Vietnamese", _CampaignType: "birthday" },
      "holiday_birthday",
    ),
    "VI_BIRTHDAY",
  );
});
test("template values preserve original English/Vietnamese date and salutation semantics", () => {
  const r = row(1, {
    Birthdate: "1980-01-01",
    _TemplateCountry: "VI",
    _ReminderOffsetDays: 1,
  });
  assert.equal(
    model.renderMessage(
      model.DEFAULTS,
      r,
      "{formal_first_name}|{vi_salutation}|{weekday_vi}|{date_full}|{time_lower}|{relative_day}",
      "2026-10-11",
    ),
    "Mr. Alex|anh Alex|Thứ 2|10/12/2026|9:30 am|tomorrow",
  );
});
test("unknown placeholders and escaped braces survive; explicit custom defaults render", () => {
  assert.equal(
    model.renderMessage(
      model.DEFAULTS,
      row(),
      "{unknown} {{first_name}} {custom_hello} {password_default-value}",
      "2026-10-11",
    ),
    "{unknown} {first_name} hello default-value",
  );
});
test("patient # search is exact and appointment context requirements are recognized", () => {
  assert.equal(model.matchesSearch(row(), "#101"), true);
  assert.equal(model.matchesSearch(row(), "#10"), false);
  assert.equal(model.hasAppointmentFields("at {time_lower}"), true);
});
test("reminder logs distinguish 1-day and 8-day sends", () => {
  const r = row(1, { _ReminderOffsetDays: 1 }),
    logs = [
      {
        AptNum: 1,
        ReminderForDate: "2026-10-12",
        Phone: "2815551000",
        ReminderOffsetDays: 8,
        Status: "sent",
      },
    ];
  assert.equal(
    model.expandAppointments([r], logs, "2026-10-11")[0].ReminderStatus,
    "",
  );
  logs[0].ReminderOffsetDays = 1;
  assert.equal(
    model.expandAppointments([r], logs, "2026-10-11")[0].ReminderStatus,
    "sent",
  );
});
test("recall operatory exclusion is defensive even if Bridge feed contains it", () => {
  assert.equal(
    model.expandAppointments([row(1, { OpName: " recall " })], [], "2026-10-11")
      .length,
    0,
  );
});
test("R5 sends sequentially, persists needs-review, and skips later stale repeats", () =>
  using({}, async (f) => {
    await f.service.send([row(1), row(2)]);
    assert.equal(f.native.length, 2);
    assert.ok(f.native.every(payload => !Object.hasOwn(payload, "dailyRecall")));
    assert.equal(f.requests.filter((r) => r.route.endsWith("/log")).length, 2);
    assert.equal(f.requests[0].body.status, "needs-review");
    await f.service.send([row(1)]);
    assert.equal(f.native.length, 2);
  }));
test("sent and needs-review rows never auto-send", () =>
  using({}, async (f) => {
    await f.service.send([
      row(1, { ReminderStatus: "sent" }),
      row(2, { ReminderStatus: "needs-review" }),
    ]);
    assert.equal(f.native.length, 0);
  }));
test("FD2 cannot use the automated R5 send or monitoring paths", () =>
  using({ machine: "FD2-FrontDesk" }, async (f) => {
    await assert.rejects(f.service.send([row()]), /FD2/);
    await assert.rejects(f.service.startMonitoring(), /R5/);
    assert.equal(f.native.length, 0);
  }));
test("no-send draft creates no Bridge log until staff confirms", () =>
  using({}, async (f) => {
    const draft = await f.service.compose(row(), "appointment");
    assert.equal(f.native[0].mode, "draft");
    assert.equal(f.requests.length, 0);
    await f.service.confirmDraft(draft.id, true);
    assert.equal(f.requests[0].body.status, "sent");
    assert.equal(f.store.state.pendingDraft, null);
  }));
test("Not sent and failed compose leave no sent log", () =>
  using({}, async (f) => {
    const draft = await f.service.compose(row());
    await f.service.confirmDraft(draft.id, false);
    assert.equal(f.requests.length, 0);
  }));
test("draft with missing datetime cannot use appointment placeholders", () =>
  using({}, async (f) => {
    await assert.rejects(
      f.service.compose(row(1, { AptDateTime: "" })),
      /date\/time/,
    );
    assert.equal(f.native.length, 0);
  }));
test("pending draft blocks another job and survives app restart", () =>
  using({}, async (f) => {
    await f.service.compose(row());
    await assert.rejects(f.service.send([row(2)]), /open draft/);
    const restarted = new Store(f.store.dir, model.DEFAULTS);
    assert.ok(restarted.state.pendingDraft?.id);
  }));
test("Bridge outage stores an outbox and keeps successful UI attempts blocked", () =>
  using(
    {
      request: () => {
        throw new Error("offline");
      },
    },
    async (f) => {
      await f.service.send([row()]);
      assert.equal(f.store.state.outbox.length, 1);
      assert.equal(f.store.state.outbox[0].body.status, "needs-review");
      await f.service.send([row()]);
      assert.equal(f.native.length, 1);
    },
  ));
test("uncertain UI errors require review and do not re-send on the next check", () =>
  using(
    {
      native: () => {
        throw new Error("focus lost after Enter");
      },
    },
    async (f) => {
      await f.service.send([row()]);
      await f.service.send([row()]);
      assert.equal(f.native.length, 1);
      assert.equal(f.requests[0].body.status, "needs-review");
    },
  ));
test("marking an offline reminder sent supersedes its pending needs-review log", () =>
  using(
    {
      request: () => {
        throw new Error("offline");
      },
    },
    async (f) => {
      await f.service.send([row()]);
      await f.service.resetOrMark([row()], true);
      assert.equal(f.store.state.outbox.length, 1);
      assert.equal(f.store.state.outbox[0].body.status, "sent");
    },
  ));
test("reset cannot race an unsynchronized reminder log", () =>
  using(
    {
      request: () => {
        throw new Error("offline");
      },
    },
    async (f) => {
      await f.service.send([row()]);
      await assert.rejects(
        f.service.resetOrMark([row()], false),
        /Synchronize/,
      );
    },
  ));
test("concurrent jobs cannot steal Phone Link from a daily batch", () =>
  using({}, async (f) => {
    f.service.monitorBusy = true;
    await assert.rejects(f.service.compose(row()), /monitoring batch/);
    assert.equal(f.native.length, 0);
  }));
test("Stop finishes one operation and prevents the next patient", () =>
  using({}, async (f) => {
    f.service.windows.run = async (payload) => {
      f.native.push(payload);
      f.service.stop();
      return { ok: true };
    };
    const result = await f.service.send([row(1), row(2)]);
    assert.equal(f.native.length, 1);
    assert.equal(result.stopped, true);
  }));
test("monitoring runs configured and 8-day dates once, and ignores late startup", () =>
  using({}, async (f) => {
    const dates = [];
    f.service.load = async (_, options) => {
      dates.push(options.date);
      return { rows: [] };
    };
    const recallDates=[];
    f.service.loadDailyRecall=async date=>{recallDates.push(date);return [];};
    await f.service.startMonitoring();
    await f.service.tick(new Date("2026-10-11T16:00:00Z"));
    await f.service.tick(new Date("2026-10-11T16:10:00Z"));
    assert.deepEqual(dates, ["2026-10-12", "2026-10-19"]);
    assert.deepEqual(recallDates,["2026-10-11"]);
    assert.equal(f.store.state.lastSchedule,"2026-10-11 11:00");
    f.store.state.lastSchedule = "";
    await f.service.tick(new Date("2026-10-11T16:31:00Z"));
    assert.equal(dates.length, 2);
  }));
test("demo confirmations cannot change production Bridge logs", () =>
  using({ demo: true }, async (f) => {
    const draft = await f.service.compose(row());
    await f.service.confirmDraft(draft.id, true);
    assert.equal(f.requests.length, 0);
    assert.deepEqual(f.store.state.ledger, {});
  }));
test("Bridge attaches Bearer auth and rejects arbitrary paths and redirects", async () => {
  const requests = [];
  const bridge = new Bridge(
    () => ({ ...model.DEFAULTS, api_token: "test" }),
    async (url, options) => {
      requests.push({ url: String(url), options });
      return { ok: true, json: async () => ({ ok: true, data: {} }) };
    },
  );
  await bridge.request("GET", "/api/sms-reminders/logs", {
    date: "2026-10-11",
  });
  assert.equal(requests[0].options.headers.Authorization, "Bearer test");
  assert.equal(requests[0].options.redirect, "error");
  await assert.rejects(
    bridge.request("GET", "https://other.example"),
    /Unsupported/,
  );
});
test("Python no-send test permits missing datetime and never creates a sent log", () =>
  using({}, async f => {
    const result=await f.service.compose(row(1,{_Kind:"patient",AptDateTime:""}),"appointment",false,true);
    assert.ok(result.message); assert.equal(f.native.length,1);
    assert.equal(f.native[0].mode,"draft"); assert.equal(f.native[0].fd2,true);
    assert.equal(f.requests.length,0); assert.equal(f.store.state.pendingDraft,null);
  }));
test("normal manual fill still requires appointment fields, including unlogged review drafts", () =>
  using({}, async f => {
    await assert.rejects(f.service.compose(row(1,{AptDateTime:""}),"appointment",false),/date\/time/);
    assert.equal(f.native.length,0);
  }));
test("Mark sent affects only review attempts; resetting clears the completed schedule", () =>
  using({}, async f => {
    await f.service.resetOrMark([row()],true);assert.equal(f.requests.length,0);
    await f.service.resetOrMark([row(1,{ReminderStatus:"needs review"})],true);
    assert.equal(f.requests[0].body.status,"sent");
    f.store.state.lastSchedule="completed";
    await f.service.resetOrMark([row()],false);assert.equal(f.store.state.lastSchedule,"");
  }));
test("Python phone normalization strips US country prefix and rejects malformed wireless numbers", () => {
  assert.equal(model.digits("+1 (281) 555-0101"),"2815550101");
  assert.equal(model.phoneFor({WirelessPhone:"+1 (281) 555-0101"}),"(281) 555-0101");
  assert.equal(model.phoneFor({WirelessPhone:"281932002",HmPhone:"2815550101"}),"");
  assert.equal(model.phoneFor({_AllowManualPhoneTarget:true,Phone:"281932002"}),"281932002");
});
test("Patient search remains available when fallback appointment feed fails", () =>
  using({request:async (_method,route) => {if(route==="/api/admin/patients")return {patients:[row(1,{AptDateTime:""})]};throw Error("appointment feed down");}},async f=>{
    const data=await f.service.load("patient",{query:"Alex"});assert.equal(data.rows.length,1);
    assert.equal(data.rows[0].AptDateTime,"");
  }));
test("Birthday campaign uses the selected date for campaign and holiday placeholders", () =>
  using({request:async()=>({patients:[row()]})},async f=>{
    const data=await f.service.load("holiday",{type:"birthday",date:"2026-10-15"});
    assert.equal(data.rows[0]._CampaignName,"10/15/2026");assert.equal(data.rows[0]._HolidayName,"10/15/2026");
  }));
test("Each manual category records the same Bridge route after staff confirmation", () =>
  using({},async f=>{
    for(const [kind,category,route] of [["patient","appointment","patient-log"],["recall","recall","recall-log"],["treatment","treatment","treatment-log"],["holiday","holiday_birthday","campaign-log"]]){
      f.service.library.templates[category]={US:"Hello {first_name}"};
      const draft=await f.service.compose(row(1,{_Kind:kind,_TemplateKey:"US",_CampaignType:"holiday",_CampaignName:"Demo"}),category);
      await f.service.confirmDraft(draft.id,true);
      assert.equal(f.requests.at(-1).route,"/api/sms-reminders/"+route);assert.equal(f.requests.at(-1).body.status,"sent");
    }
  }));
test("daily Recall loads exact-date contract, all pages, and language templates with no appointment dependency",()=>using({
  request:async(method,route,params)=>{
    assert.equal(route,"/api/sms-reminders/recall-candidates");assert.equal(params.mode,"daily");
    return {contract:"calendar-6-month-v2",date:params.date,patients:params.afterPatNum?[
      row(501,{PatNum:501,Language:"Vietnamese",AptDateTime:"",LastProcDate:"2026-04-23"})
    ]:Array.from({length:500},(_,i)=>row(i+1,{PatNum:i+1,Language:i%2?"Spanish":"English",AptDateTime:"",LastProcDate:"2026-04-23"}))};
  }
},async f=>{
  Object.assign(f.service.library.templates.appointment,{"6M RECALL - EN":"EN {first_name}","6M RECALL - ES":"ES {first_name}","6M RECALL - VI":"VI {first_name}"});
  const rows=await f.service.loadDailyRecall("2026-10-23");assert.equal(rows.length,501);
  assert.deepEqual([rows[0]._TemplateKey,rows[1]._TemplateKey,rows.at(-1)._TemplateKey],["6M RECALL - EN","6M RECALL - ES","6M RECALL - VI"]);
  assert.ok(rows.every(r=>r._TemplateCategory==="appointment"));
  assert.deepEqual(f.requests.map(r=>r.params.afterPatNum),[0,500]);
  assert.ok(rows.every(r=>r._Kind==="recall"&&r._DailyRecallDate==="2026-10-23"));
}));
test("legacy Bridge Recall lookup shows only documented visits and deduplicates appointments", () =>
  using({
    request: async (method, route, params) => {
      assert.equal(method, "GET");
      if (route.endsWith("/recall-candidates")) return { codes: ["D1110"], patients: [] };
      if (route.endsWith("/admin/patients")) return { patients: [row(1, { PatNum: 70 })] };
      if (route.endsWith("/admin/appointments")) {
        assert.equal(params.date, "2026-05-07");
        return { appointments: [70, 70, 71, 72].map((PatNum, i) => row(i + 1, { PatNum })) };
      }
      if (route.endsWith("/patient-history")) {
        const context = {
          70: "Recall - D1110, D4341 - last visit 05/07/2026",
          71: "Recall - D1110 - last visit 05/07/2026",
          72: "Recall - D1110 - last visit 05/08/2026",
        }[params.patNum];
        return { history: [{ MessageType: "recall", Context: context, Status: "needs-review" }] };
      }
      throw new Error("Unexpected Bridge request");
    },
  }, async (f) => {
    const byPatient = await f.service.load("recall", { lookup: { patNum: 70 }, codes: "D1110" });
    assert.equal(byPatient.legacyRecallLookup, true);
    assert.equal(byPatient.rows[0].LastProcDate, "2026-05-07");
    assert.equal(byPatient.rows[0].ProcedureCodes, "D1110");
    assert.equal(byPatient.rows[0].RecallSentCount, 0);
    assert.equal(byPatient.rows[0]._RecallLookup, true);
    const draft = await f.service.compose(byPatient.rows[0], "recall");
    assert.equal(draft.row.PatNum, 70);
    assert.equal(f.native[0].mode, "draft");
    await f.service.confirmDraft(draft.id, false);
    f.requests.length = 0;
    const byDate = await f.service.load("recall", { lookup: { serviceDate: "2026-05-07" }, codes: "D1110" });
    assert.deepEqual(byDate.rows.map((row) => row.PatNum), [70, 71]);
    assert.deepEqual(f.requests.filter((r) => r.route.endsWith("/patient-history")).map((r) => r.params.patNum), [70, 71, 72]);
    assert.equal(f.native.length, 1);
  }));
test("old Bridge and missing-language Recall templates block automatic sending",()=>using({request:async()=>({patients:[]})},async f=>{
  await assert.rejects(f.service.loadDailyRecall("2026-10-23"),/Update SERVER/);assert.equal(f.native.length,0);
  f.service.bridge.request=async()=>({contract:"calendar-6-month-v2",date:"2026-10-23",patients:[row(1,{Language:"Spanish",LastProcDate:"2026-04-23"})]});
  await assert.rejects(f.service.loadDailyRecall("2026-10-23"),/Missing ES/);assert.equal(f.native.length,0);
  f.service.library.templates.appointment["6M RECALL - ES"]="Cita {date_full}";
  await assert.rejects(f.service.loadDailyRecall("2026-10-23"),/appointment fields/);
}));
test("daily Recall reserves before Phone Link, logs Recall token and reuses local/server duplicate guards",()=>using({
 request:async(method,route)=>route.endsWith("recall-claim")?{claimed:true,token:"dispatch-test"}:{}
},async f=>{
 const target=row(1,{_Kind:"recall",_DailyRecall:true,_DailyRecallDate:"2026-10-23",LastProcDate:"2026-04-23",AptNum:null,AptDateTime:""});
 f.service.recallMonitoring=true;
 const result=await f.service.send([target],true);assert.equal(result.completed,1);assert.equal(f.native.length,1);
 assert.equal(f.native[0].message,"Recall Alex");
 assert.equal(f.native[0].dailyRecall,true);
 assert.equal(f.requests[0].route,"/api/sms-reminders/recall-claim");
 assert.equal(f.requests[1].route,"/api/sms-reminders/recall-log");
 assert.equal(f.requests[1].body.dispatchToken,"dispatch-test");assert.equal(f.requests[1].body.dailyRecall,true);
 assert.equal(f.requests[1].body.status,"needs-review");
 assert.ok(f.requests.every(r=>r.route!=="/api/sms-reminders/log"));
 assert.equal((await f.service.send([target],true)).skipped,1);assert.equal(f.native.length,1);
 f.store.state.ledger={};f.service.bridge.request=async()=>({claimed:false});
 assert.equal((await f.service.send([target],true)).skipped,1);assert.equal(f.native.length,1);
}));
test("uncertain daily Recall stays blocked and failed log sync retries only the log",()=>using({
 request:async(method,route)=>{if(route.endsWith("recall-claim"))return {claimed:true,token:"dispatch-test"};throw Error("Bridge offline");},
 native:async()=>{throw Error("Uncertain send");}
},async f=>{
 const target=row(1,{_Kind:"recall",_DailyRecall:true,_DailyRecallDate:"2026-10-23",LastProcDate:"2026-04-23",AptDateTime:""});
 f.service.recallMonitoring=true;assert.equal((await f.service.send([target],true)).failed,1);
 assert.equal(f.store.state.outbox.length,1);assert.equal(f.store.state.outbox[0].body.dailyRecall,true);
 assert.equal((await f.service.send([target],true)).skipped,1);assert.equal(f.native.length,1);
 f.service.bridge.request=async()=>({});await f.service.syncOutbox();assert.equal(f.store.state.outbox.length,0);assert.equal(f.native.length,1);
}));
test("One Start runs Appointment and Recall using the existing appointment-category 6M DB template",()=>using({
 request:async(method,route,params)=>{
  if(route.endsWith("recall-candidates"))return {contract:"calendar-6-month-v2",date:params.date,patients:[row(1,{AptDateTime:"",LastProcDate:"2026-04-23"})]};
  if(route.endsWith("recall-claim"))return {claimed:true,token:"dispatch-test"};
  return {appointments:[],logs:[]};
 }
},async f=>{
 await f.service.startMonitoring();await f.service.tick(new Date("2026-10-23T16:00:00Z"));
 assert.equal(f.store.state.lastSchedule,"2026-10-23 11:00");assert.equal(f.native.length,1);
 assert.equal(f.requests.some(r=>r.route.endsWith("recall-candidates")),true);
 assert.equal(f.store.state.lastRecallSchedule,"2026-10-23 11:00");
 assert.equal(f.native[0].message,"6M Recall Alex");
 assert.equal(f.requests.find(r=>r.route.endsWith("recall-log")).body.message,"6M Recall Alex");
 assert.deepEqual(f.requests.filter(r=>r.route.endsWith("appointments")).map(r=>r.params.date),["2026-10-24","2026-10-31"]);
 await f.service.tick(new Date("2026-10-23T16:10:00Z"));assert.equal(f.native.length,1);
}));
test("One monitoring time drives both batches, ignoring the deprecated Recall-only time",()=>using({config:{recall_send_time:"12:00"}},async f=>{
 const calls=[];f.service.load=async()=>({rows:[]});
 f.service.loadDailyRecall=async date=>{calls.push(date);return [];};
 await f.service.startMonitoring();
 await f.service.tick(new Date("2026-10-23T16:00:00Z"));
 assert.deepEqual(calls,["2026-10-23"]);assert.equal(f.store.state.lastSchedule,"2026-10-23 11:00");
 assert.equal(f.store.state.lastRecallSchedule,"2026-10-23 11:00");
 await f.service.tick(new Date("2026-10-23T17:00:00Z"));assert.equal(calls.length,1);
}));
test("One Stop disables both batches, including legacy per-stream stop entrypoints",()=>using({},async f=>{
 await f.service.startMonitoring();assert.equal(f.service.monitoring,true);assert.equal(f.service.recallMonitoring,true);
 f.service.stopMonitoring("appointment");assert.equal(f.service.monitoring,false);assert.equal(f.service.recallMonitoring,false);
 await f.service.startMonitoring();f.service.stopMonitoring("recall");assert.equal(f.service.monitoring,false);assert.equal(f.service.recallMonitoring,false);
}));
test("Appointment failure does not block Recall or its completion state",()=>using({},async f=>{
 f.service.load=async()=>{throw Error("appointment feed down");};
 let recall=0;f.service.loadDailyRecall=async()=>{recall++;return [];};
 await f.service.startMonitoring();await f.service.startMonitoring("recall");
 await f.service.tick(new Date("2026-10-23T16:00:00Z"));
 assert.equal(recall,1);assert.equal(f.store.state.lastSchedule,"");assert.equal(f.store.state.lastRecallSchedule,"2026-10-23 11:00");
 assert.ok(f.service.scheduleRetry.appointment);assert.equal(f.service.scheduleRetry.recall,undefined);
}));
test("Stop Monitoring during an active send finishes that patient and disables both batches",()=>using({},async f=>{
 await f.service.startMonitoring();await f.service.startMonitoring("recall");
 f.service.demo=true;f.service.library.templates.recall={US:"Hello {first_name}"};
 f.service.windows.run=async payload=>{f.native.push(payload);f.service.stopMonitoring("recall");return {};};
 const rows=[1,2].map(n=>row(n,{_DailyRecall:true,_Kind:"recall",_TemplateKey:"US",LastProcDate:"2026-04-23",AptDateTime:""}));
 const result=await f.service.send(rows,true);
 assert.equal(result.completed,1);assert.equal(f.native.length,1);assert.equal(f.service.monitoring,false);assert.equal(f.service.recallMonitoring,false);
}));
test("6M template selection uses named DB messages by language and never substitutes generic Recall or appointment",()=>{
 const library={templates:{appointment:{US:"appointment", "6M RECALL - EN":"EN", "6M RECALL - ES":"ES", "6M RECALL - VI":"VI"},recall:{US:"wrong generic",ES:"wrong generic"}}};
 for(const [language,key] of [["English","EN"],["Spanish","ES"],["Vietnamese","VI"]]) {
   const choice=model.pickDailyRecallTemplate(library,{Language:language});assert.equal(choice.key,`6M RECALL - ${key}`);assert.equal(choice.category,"appointment");
 }
 assert.equal(model.pickTemplate(library.templates,{Language:"English"},"appointment"),"US");
 delete library.templates.appointment["6M RECALL - ES"];
 assert.throws(()=>model.pickDailyRecallTemplate(library,{Language:"Spanish"}),/Missing ES/);
 library.templates.appointment["6M_RECALL_EN"]="duplicate";
 assert.throws(()=>model.pickDailyRecallTemplate(library,{Language:"English"}),/Multiple US/);
 assert.equal(model.pickTemplate({appointment:{"6M RECALL - EN":"recall"}},{Language:"English"},"appointment"),"");
});
test("Unified daily Recall sends the DB 6M messages in English, Spanish and Vietnamese and records only Recall logs",()=>using({
 request:async(method,route,params)=>{
  if(route.endsWith("recall-candidates"))return {contract:"calendar-6-month-v2",date:params.date,patients:["English","Spanish","Vietnamese"].map((Language,i)=>row(i+1,{Language,AptDateTime:"",LastProcDate:"2026-04-23"}))};
  if(route.endsWith("recall-claim"))return {claimed:true,token:"dispatch-test"};
  return {};
 }
},async f=>{
 Object.assign(f.service.library.templates.appointment,{"6M RECALL - EN":"EN 6M {first_name}","6M RECALL - ES":"ES 6M {first_name}","6M RECALL - VI":"VI 6M {first_name}"});
 await f.service.startMonitoring();const rows=await f.service.loadDailyRecall("2026-10-23");
 await f.service.send(rows,true);
 assert.deepEqual(f.native.map(r=>r.message),["EN 6M Alex","ES 6M Alex","VI 6M Alex"]);
 assert.equal(f.requests.filter(r=>r.route.endsWith("recall-log")).length,3);
 assert.equal(f.requests.some(r=>r.route==="/api/sms-reminders/log"),false);
 await f.service.send(rows,true);assert.equal(f.native.length,3);
}));
export default cases;

test("Exact #patient search reaches Bridge before pagination and excludes partial matches",()=>
 using({request:async(_method,route,params)=>{
  if(route!=="/api/admin/patients")throw Error("unexpected route");
  assert.equal(params.q,"#70");assert.equal(params.offset,0);
  return {patients:[row(1,{PatNum:70}),row(2,{PatNum:170}),row(3,{PatNum:700})]};
 }},async f=>{
  const data=await f.service.load("patient",{query:"  #70  ",offset:100});
  assert.deepEqual(data.rows.map(r=>r.PatNum),[70]);assert.equal(data.hasMore,false);assert.equal(f.native.length,0);
  assert.equal(model.matchesSearch({PatNum:70},"#70"),true);
  assert.equal(model.matchesSearch({PatNum:170},"#70"),false);
  assert.equal(model.matchesSearch({PatNum:70},"#0070"),true);
 }));

test("Patient #70 travels through real HTTP encoding and returns only PatNum 70",async()=>{
 const {createServer}=await import('node:http');
 const {adminPatientSearchFilter}=await import('../../src/adminPatientSearch.js');
 const requests=[];
 const server=createServer((req,res)=>{
  const url=new URL(req.url,'http://localhost');requests.push(url);
  if(url.pathname!=="/api/admin/patients"){res.writeHead(404);res.end();return;}
  const s=adminPatientSearchFilter(url.searchParams.get('q'),url.searchParams.get('patNum'));
  const candidates=[row(1,{PatNum:70}),...Array.from({length:70},(_,i)=>row(i,{PatNum:1000+i*100+70}))];
  const patients=candidates.filter(p=>s.exact&&p.PatNum===s.values[0]);
  res.setHeader('Content-Type','application/json');res.end(JSON.stringify({ok:true,data:{patients}}));
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{
  const bridge=new Bridge(()=>({bridge_url:`http://127.0.0.1:${server.address().port}`,api_token:'synthetic-test-only'}));
  await using({request:(...args)=>bridge.request(...args)},async f=>{
   const result=await f.service.load('patient',{query:'#70',offset:50});
   assert.deepEqual(result.rows.map(r=>r.PatNum),[70]);assert.equal(f.native.length,0);
  });
  assert.equal(requests[0].searchParams.get('q'),'#70');assert.equal(requests[0].searchParams.get('patNum'),'70');
 }finally{await new Promise(resolve=>server.close(resolve));}
});
