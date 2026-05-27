import test from "node:test";
import assert from "node:assert/strict";
import {
  ADMIN_USERS_DEFAULT_LIMIT,
  countAutoRebalanceHistorySegments,
  parseAdminUsersListQuery,
  parseIsoDateEnd,
  parseIsoDateStart,
  userMatchesDateRange,
  userMatchesDecimalRange,
  userMatchesIntRange,
  userMatchesSearch,
} from "../src/admin/adminUsersList.ts";

test("parseAdminUsersListQuery applies defaults", () => {
  const parsed = parseAdminUsersListQuery({});
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.data.limit, ADMIN_USERS_DEFAULT_LIMIT);
  assert.equal(parsed.data.offset, 0);
});

test("parseAdminUsersListQuery parses pagination and filters", () => {
  const parsed = parseAdminUsersListQuery({
    limit: "20",
    offset: "10",
    search: "@Alice",
    createdFrom: "2025-01-01",
    createdTo: "2025-12-31",
    creditsMin: "5",
    creditsMax: "100.5",
    autoHistoryMin: "1",
    autoHistoryMax: "10",
    activeAutoMin: "0",
    activeAutoMax: "5",
  });
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.data.limit, 20);
  assert.equal(parsed.data.offset, 10);
  assert.equal(parsed.data.search, "alice");
  assert.equal(parsed.data.createdFrom, "2025-01-01");
  assert.equal(parsed.data.creditsMin, "5");
  assert.equal(parsed.data.autoHistoryMin, 1);
  assert.equal(parsed.data.activeAutoMax, 5);
});

test("parseAdminUsersListQuery rejects invalid query", () => {
  assert.equal(parseAdminUsersListQuery({ limit: 0 }).ok, false);
  assert.equal(parseAdminUsersListQuery({ creditsMin: "abc" }).ok, false);
  assert.equal(parseAdminUsersListQuery({ createdFrom: "2025-13-01" }).ok, false);
  assert.equal(parseAdminUsersListQuery({ autoHistoryMin: "-1" }).ok, false);
  assert.equal(parseAdminUsersListQuery({ activeAutoMin: "1.5" }).ok, false);
});

test("userMatchesSearch is case-insensitive substring", () => {
  assert.equal(userMatchesSearch("AliceSmith", "alice"), true);
  assert.equal(userMatchesSearch(null, "bob"), false);
  assert.equal(userMatchesSearch("alice", undefined), true);
});

test("userMatchesDateRange respects inclusive day bounds", () => {
  const mid = new Date("2025-06-15T12:00:00.000Z");
  assert.equal(userMatchesDateRange(mid, "2025-06-15", "2025-06-15"), true);
  assert.equal(userMatchesDateRange(mid, "2025-06-16"), false);
  assert.equal(
    userMatchesDateRange(new Date("2025-06-15T23:59:59.999Z"), undefined, "2025-06-15"),
    true,
  );
  assert.equal(parseIsoDateStart("2025-06-15").toISOString(), "2025-06-15T00:00:00.000Z");
  assert.equal(parseIsoDateEnd("2025-06-15").toISOString(), "2025-06-15T23:59:59.999Z");
});

test("userMatchesDecimalRange checks min and max", () => {
  assert.equal(userMatchesDecimalRange("10", "5", "20"), true);
  assert.equal(userMatchesDecimalRange("3", "5"), false);
  assert.equal(userMatchesDecimalRange("25", undefined, "20"), false);
});

test("userMatchesIntRange checks min and max", () => {
  assert.equal(userMatchesIntRange(10, 5, 20), true);
  assert.equal(userMatchesIntRange(3, 5), false);
  assert.equal(userMatchesIntRange(25, undefined, 20), false);
});

test("countAutoRebalanceHistorySegments counts only rebalance closeReason", () => {
  const automation = {
    positionChain: {
      segments: [
        { closeReason: "rebalance" },
        { closeReason: "rebalance" },
        { closeReason: "manual_rebalance" },
        { closeReason: "closed" },
      ],
    },
  };
  assert.equal(countAutoRebalanceHistorySegments(automation), 2);
  assert.equal(countAutoRebalanceHistorySegments(null), 0);
  assert.equal(countAutoRebalanceHistorySegments({}), 0);
});

test("in-memory pagination slice mirrors limit/offset semantics", () => {
  const all = Array.from({ length: 25 }, (_, i) => i + 1);
  const limit = 10;
  const offset = 10;
  const page = all.slice(offset, offset + limit);
  assert.deepEqual(page, [11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
  assert.equal(Math.ceil(all.length / limit), 3);
});

test("in-memory filter pipeline matches expected totals", () => {
  type MemUser = {
    username: string | null;
    createdAt: Date;
    credits: string;
    autoHistory: number;
    activeAuto: number;
  };

  const rows: MemUser[] = [
    {
      username: "alpha",
      createdAt: new Date("2025-01-10T00:00:00.000Z"),
      credits: "15",
      autoHistory: 3,
      activeAuto: 1,
    },
    {
      username: "beta",
      createdAt: new Date("2025-02-01T00:00:00.000Z"),
      credits: "3",
      autoHistory: 0,
      activeAuto: 0,
    },
    {
      username: "alphabet",
      createdAt: new Date("2025-03-01T00:00:00.000Z"),
      credits: "50",
      autoHistory: 5,
      activeAuto: 2,
    },
  ];

  const filters = {
    search: "alpha",
    createdFrom: "2025-01-01",
    createdTo: "2025-02-28",
    creditsMin: "10",
    autoHistoryMin: 1,
    activeAutoMin: 1,
  };

  const filtered = rows.filter(
    (u) =>
      userMatchesSearch(u.username, filters.search) &&
      userMatchesDateRange(u.createdAt, filters.createdFrom, filters.createdTo) &&
      userMatchesDecimalRange(u.credits, filters.creditsMin) &&
      userMatchesIntRange(u.autoHistory, filters.autoHistoryMin) &&
      userMatchesIntRange(u.activeAuto, filters.activeAutoMin),
  );

  assert.equal(filtered.length, 1);
  assert.equal(filtered[0]?.username, "alpha");
});
