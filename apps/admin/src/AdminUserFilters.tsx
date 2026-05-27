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
          <span className="admin-filter-label">Auto rebalances min</span>
          <input
            className="admin-input"
            type="text"
            inputMode="numeric"
            value={filters.autoHistoryMin}
            onChange={(e) => onChange("autoHistoryMin", e.target.value)}
            placeholder="0"
            autoComplete="off"
          />
        </label>
        <label className="admin-filter-field">
          <span className="admin-filter-label">Auto rebalances max</span>
          <input
            className="admin-input"
            type="text"
            inputMode="numeric"
            value={filters.autoHistoryMax}
            onChange={(e) => onChange("autoHistoryMax", e.target.value)}
            placeholder="any"
            autoComplete="off"
          />
        </label>
      </div>

      <div className="admin-filter-row">
        <label className="admin-filter-field">
          <span className="admin-filter-label">Active auto min</span>
          <input
            className="admin-input"
            type="text"
            inputMode="numeric"
            value={filters.activeAutoMin}
            onChange={(e) => onChange("activeAutoMin", e.target.value)}
            placeholder="0"
            autoComplete="off"
          />
        </label>
        <label className="admin-filter-field">
          <span className="admin-filter-label">Active auto max</span>
          <input
            className="admin-input"
            type="text"
            inputMode="numeric"
            value={filters.activeAutoMax}
            onChange={(e) => onChange("activeAutoMax", e.target.value)}
            placeholder="any"
            autoComplete="off"
          />
        </label>
      </div>

      <p className="admin-muted admin-filter-hint">
        Active auto slots use subscription limits (e.g. 1/1 free, 2/5 club, n/∞ unlimited).
      </p>

      <button type="button" className="admin-btn secondary small admin-filter-reset" onClick={onReset}>
        Reset filters
      </button>
    </section>
  );
}
