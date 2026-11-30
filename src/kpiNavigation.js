/** Explicit destinations for the shared KPI cards. Filtered metrics use the narrowest existing list filter. */
export function kpiNavigationTarget(id) {
  const targets = {
    clients: { page: 'clients' },
    initiatives: { page: 'initiatives' },
    opportunities: { page: 'pipeline', view: 'table' },
    pipeline: { page: 'pipeline', filters: { outcome: 'open' } },
    won: { page: 'pipeline', filters: { outcome: 'won' } },
    agreements: { page: 'agreements' },
    projects: { page: 'projects' },
  };
  const target = targets[id] || targets.opportunities;
  return { ...target, ...(target.filters ? { filters: { ...target.filters } } : {}) };
}

export function navigateFromKpi(onNavigate, id) {
  const { page, ...options } = kpiNavigationTarget(id);
  onNavigate(page, options);
}
