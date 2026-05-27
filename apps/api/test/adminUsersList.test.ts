import test from "node:test";
import assert from "node:assert/strict";
import {
  ADMIN_USERS_DEFAULT_LIMIT,
  parseAdminUsersListQuery,
  parseIsoDateEnd,
  parseIsoDateStart,
  userMatchesDateRange,
  userMatchesDecimalRange,
  userMatchesSearch,
  weiToEth,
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
    nativeMin: "0.01",
    nativeMax: "1",
  });
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.data.limit, 20);
  assert.equal(parsed.data.offset, 10);
  assert.equal(parsed.data.search, "alice");
  assert.equal(parsed.data.createdFrom, "2025-01-01");
  assert.equal(parsed.data.creditsMin, "5");
  assert.equal(parsed.data.nativeMax, "1");
});

test("parseAdminUsersListQuery rejects invalid query", () => {
  assert.equal(parseAdminUsersListQuery({ limit: 0 }).ok, false);
  assert.equal(parseAdminUsersListQuery({ creditsMin: "abc" }).ok, false);
  assert.equal(parseAdminUsersListQuery({ createdFrom: "2025-13-01" }).ok, false);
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

test("weiToEth converts wei string to ETH units", () => {
  assert.equal(weiToEth("1000000000000000000"), 1);
  assert.equal(weiToEth(null), 0);
  assert.equal(weiToEth("0"), 0);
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
    nativeWei: string | null;
  };

  const rows: MemUser[] = [
    {
      username: "alpha",
      createdAt: new Date("2025-01-10T00:00:00.000Z"),
      credits: "15",
      nativeWei: "2000000000000000000",
    },
    {
      username: "beta",
      createdAt: new Date("2025-02-01T00:00:00.000Z"),
      credits: "3",
      nativeWei: "500000000000000000",
    },
    {
      username: "alphabet",
      createdAt: new Date("2025-03-01T00:00:00.000Z"),
      credits: "50",
      nativeWei: null,
    },
  ];

  const filters = {
    search: "alpha",
    createdFrom: "2025-01-01",
    createdTo: "2025-02-28",
    creditsMin: "10",
    nativeMin: "1",
  };

  const filtered = rows.filter(
    (u) =>
      userMatchesSearch(u.username, filters.search) &&
      userMatchesDateRange(u.createdAt, filters.createdFrom, filters.createdTo) &&
      userMatchesDecimalRange(u.credits, filters.creditsMin) &&
      userMatchesDecimalRange(weiToEth(u.nativeWei), filters.nativeMin),
  );

  assert.equal(filtered.length, 1);
  assert.equal(filtered[0]?.username, "alpha");
});
