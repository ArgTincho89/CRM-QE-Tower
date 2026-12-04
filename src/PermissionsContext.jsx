import { createContext, useContext, useMemo } from 'react';
import { hasPermission } from './permissions.js';

/**
 * Effective permissions of the signed-in user (from /api/me) and the permission module of the
 * section being rendered. Shared components (RecordPanel, RecordDialog, ExportMenu, Notas y
 * acciones) read both to hide what the profile cannot do. Without a provider everything is
 * allowed, so components rendered in isolation keep working; the server always enforces.
 */
const PermissionsContext = createContext(null);
const ModuleContext = createContext(null);

export function PermissionsProvider({ permissions, children }) {
  return <PermissionsContext.Provider value={permissions || null}>{children}</PermissionsContext.Provider>;
}

/** Declares the permission module of everything rendered inside. */
export function ModuleScope({ module, children }) {
  return <ModuleContext.Provider value={module || null}>{children}</ModuleContext.Provider>;
}

/** `can(moduleId, action)` for the signed-in user. */
export function usePermissions() {
  const permissions = useContext(PermissionsContext);
  return useMemo(() => ({
    permissions,
    can: (moduleId, action = 'view') => (permissions === null ? true : hasPermission(permissions, moduleId, action)),
  }), [permissions]);
}

/** View/edit/delete/export flags of `moduleOverride`, or of the enclosing ModuleScope. */
export function useModuleAccess(moduleOverride = null) {
  const permissions = useContext(PermissionsContext);
  const scoped = useContext(ModuleContext);
  const module = moduleOverride || scoped;
  return useMemo(() => {
    const can = (action) => permissions === null || !module ? true : hasPermission(permissions, module, action);
    return { module, canView: can('view'), canEdit: can('edit'), canDelete: can('delete'), canExport: can('export') };
  }, [permissions, module]);
}
