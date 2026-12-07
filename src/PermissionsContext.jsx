import { createContext, useContext, useMemo } from 'react';
import { hasPermission } from './permissions.js';

/**
 * Effective permissions of the signed-in user (from /api/me) and the permission module of the
 * section being rendered. Shared components (RecordPanel, RecordDialog, ExportMenu, Notas y
 * acciones) read both to hide what the profile cannot do. Without a provider everything is
 * allowed, so components rendered in isolation keep working; the server always enforces.
 */
const PermissionsContext = createContext(null);
const ScopesContext = createContext(null);
const ModuleContext = createContext(null);
const LimitedContext = createContext(false);

export function PermissionsProvider({ permissions, scopes = null, limited = false, children }) {
  return <LimitedContext.Provider value={limited}><ScopesContext.Provider value={scopes}><PermissionsContext.Provider value={permissions || null}>{children}</PermissionsContext.Provider></ScopesContext.Provider></LimitedContext.Provider>;
}

/** Declares the permission module of everything rendered inside. */
export function ModuleScope({ module, children }) {
  return <ModuleContext.Provider value={module || null}>{children}</ModuleContext.Provider>;
}

/** `can(moduleId, action)` for the signed-in user. */
export function usePermissions() {
  const permissions = useContext(PermissionsContext);
  const scopes = useContext(ScopesContext);
  const limited = useContext(LimitedContext);
  return useMemo(() => ({
    permissions,
    scopes,
    can: (moduleId, action = 'view') => (!limited || action === 'view') && (permissions === null ? true : hasPermission(permissions, moduleId, action)),
  }), [permissions, scopes, limited]);
}

/** View/edit/delete/export flags of `moduleOverride`, or of the enclosing ModuleScope. */
export function useModuleAccess(moduleOverride = null) {
  const permissions = useContext(PermissionsContext);
  const limited = useContext(LimitedContext);
  const scoped = useContext(ModuleContext);
  const module = moduleOverride || scoped;
  return useMemo(() => {
    const can = (action) => (!limited || action === 'view') && (permissions === null || !module ? true : hasPermission(permissions, module, action));
    return { module, canView: can('view'), canEdit: can('edit'), canDelete: can('delete'), canExport: can('export') };
  }, [permissions, module, limited]);
}
