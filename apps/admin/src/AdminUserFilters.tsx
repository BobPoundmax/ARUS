import type { AdminUsersFilters } from "./types";

type FilterField = keyof AdminUsersFilters;

export function AdminUserFilters({
  filters,
  onChange,
  onReset,
}: {
  filters: AdminUsersFilters;
  onChange: (field: FilterField, value: string) => void;
  onReset: () => void;
}) {
  return (
    <section className="admin-filters" aria-label="User filters">
      <label className="admin-filter-field admin-filter-field--full">
        <span className="admin-filter-label">Search username</span>
        <input
          className="admin-input"
          type="search"
          value={filters.search}
          onChange={(e) => onChange("search", e.target.value)}
          placeholder="@username"
          autoComplete="off"
        />
      </label>

      <div className="admin-filter-row">
        <label className="admin-filter-field">
          <span className="admin-filter-label">Registered from</span>
          <input
            className="admin-input"
            type="date"
            value={filters.createdFrom}
            onChange={(e) => onChange("createdFrom", e.target.value)}
          />
        </label>
        <label className="admin-filter-field">
          <span className="admin-filter-label">Registered to</span>
          <input
            className="admin-input"
            type="date"
            value={filters.createdTo}
            onChange={(e) => onChange("createdTo", e.target.value)}
          />
        </label>
      </div>

      <div className="admin-filter-row">
        <label className="admin-filter-field">
          <span className="admin-filter-label">Credits min</span>
          <input
            className="admin-input"
            type="text"
            inputMode="decimal"
            value={filters.creditsMin}
            onChange={(e) => onChange("creditsMin", e.target.value)}
            placeholder="0"
            autoComplete="off"
          />
        </label>
        <label className="admin-filter-field">
          <span className="admin-filter-label">Credits max</span>
          <input
            className="admin-input"
            type="text"
            inputMode="decimal"
            value={filters.creditsMax}
            onChange={(e) => onChange("creditsMax", e.target.value)}
            placeholder="any"
            autoComplete="off"
          />
        </label>
      </div>

      <div className="admin-filter-row">
        <label className="admin-filter-field">
          <span className="admin-filter-label">Native min (ETH)</span>
          <input
            className="admin-input"
            type="text"
            inputMode="decimal"
            value={filters.nativeMin}
            onChange={(e) => onChange("nativeMin", e.target.value)}
            placeholder="0"
            autoComplete="off"
          />
        </label>
        <label className="admin-filter-field">
          <span className="admin-filter-label">Native max (ETH)</span>
          <input
            className="admin-input"
            type="text"
            inputMode="decimal"
            value={filters.nativeMax}
            onChange={(e) => onChange("nativeMax", e.target.value)}
            placeholder="any"
            autoComplete="off"
          />
        </label>
      </div>

      <p className="admin-muted admin-filter-hint">Native balance uses the user&apos;s default chain.</p>

      <button type="button" className="admin-btn secondary small admin-filter-reset" onClick={onReset}>
        Reset filters
      </button>
    </section>
  );
}
