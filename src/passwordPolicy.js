// Password policy shown and pre-validated in the UI. The server (server/auth.js) holds the same
// limits and always validates again.
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 200;

/** Spanish error message for an unacceptable new password, or '' when it is valid. */
export function validateNewPassword(password) {
  const value = typeof password === 'string' ? password : '';
  if (!value) return 'Este campo es obligatorio';
  if (value.length < PASSWORD_MIN_LENGTH) return `La contraseña debe tener al menos ${PASSWORD_MIN_LENGTH} caracteres.`;
  if (value.length > PASSWORD_MAX_LENGTH) return `La contraseña no puede superar los ${PASSWORD_MAX_LENGTH} caracteres.`;
  return '';
}

/** Field errors of the own-password form ({ currentPassword, newPassword, confirmPassword }). */
export function validatePasswordChange({ currentPassword, newPassword, confirmPassword }) {
  const errors = {};
  if (!currentPassword) errors.currentPassword = 'Este campo es obligatorio';
  const newError = validateNewPassword(newPassword);
  if (newError) errors.newPassword = newError;
  else if (currentPassword && newPassword === currentPassword) errors.newPassword = 'La nueva contraseña debe ser distinta de la actual.';
  if (!confirmPassword) errors.confirmPassword = 'Este campo es obligatorio';
  else if (!newError && confirmPassword !== newPassword) errors.confirmPassword = 'Las contraseñas no coinciden.';
  return errors;
}
