import { ADMIN_USERS_PAGE_SIZE, type AdminUsersFilters } from "../types";

export function buildAdminUsersQueryPath(
  filters: AdminUsersFilters,
  page: number,
  pageSize = ADMIN_USERS_PAGE_SIZE,
): string {
  const params = new URLSearchParams();
  params.set("limit", String(pageSize));
  params.set("offset", String(page * pageSize));

  const search = filters.search.trim().replace(/^@+/, "");
  if (search) params.set("search", search);
  if (filters.createdFrom) params.set("createdFrom", filters.createdFrom);
  if (filters.createdTo) params.set("createdTo", filters.createdTo);
  if (filters.creditsMin.trim()) params.set("creditsMin", filters.creditsMin.trim());
  if (filters.creditsMax.trim()) params.set("creditsMax", filters.creditsMax.trim());
  if (filters.autoHistoryMin.trim()) params.set("autoHistoryMin", filters.autoHistoryMin.trim());
  if (filters.autoHistoryMax.trim()) params.set("autoHistoryMax", filters.autoHistoryMax.trim());
  if (filters.activeAutoMin.trim()) params.set("activeAutoMin", filters.activeAutoMin.trim());
  if (filters.activeAutoMax.trim()) params.set("activeAutoMax", filters.activeAutoMax.trim());

  return `/admin/users?${params.toString()}`;
}

export function hasActiveAdminUsersFilters(filters: AdminUsersFilters): boolean {
  return (
    filters.search.trim().length > 0 ||
    filters.createdFrom.length > 0 ||
    filters.createdTo.length > 0 ||
    filters.creditsMin.trim().length > 0 ||
    filters.creditsMax.trim().length > 0 ||
    filters.autoHistoryMin.trim().length > 0 ||
    filters.autoHistoryMax.trim().length > 0 ||
    filters.activeAutoMin.trim().length > 0 ||
    filters.activeAutoMax.trim().length > 0
  );
}
