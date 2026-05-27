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
  if (filters.nativeMin.trim()) params.set("nativeMin", filters.nativeMin.trim());
  if (filters.nativeMax.trim()) params.set("nativeMax", filters.nativeMax.trim());

  return `/admin/users?${params.toString()}`;
}

export function hasActiveAdminUsersFilters(filters: AdminUsersFilters): boolean {
  return (
    filters.search.trim().length > 0 ||
    filters.createdFrom.length > 0 ||
    filters.createdTo.length > 0 ||
    filters.creditsMin.trim().length > 0 ||
    filters.creditsMax.trim().length > 0 ||
    filters.nativeMin.trim().length > 0 ||
    filters.nativeMax.trim().length > 0
  );
}
