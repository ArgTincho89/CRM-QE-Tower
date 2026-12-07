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

/** Filters that make an opportunity-type breakdown row reproduce its KPI slice in the list. */
export function opportunityBreakdownNavigationFilters(typeId, year, deliveryType = 'all') {
  const filters = { opportunityType: typeId === 'none' ? 'none' : String(typeId || ''), deliveryType, outcome: 'open' };
  if (Number.isInteger(year)) {
    filters.createdFrom = `${year}-01-01`;
    filters.createdTo = `${year}-12-31`;
  }
  return filters;
}

export function navigateFromOpportunityBreakdown(onNavigate, typeId, year, deliveryType = 'all') {
  onNavigate('pipeline', { filters: opportunityBreakdownNavigationFilters(typeId, year, deliveryType) });
}
