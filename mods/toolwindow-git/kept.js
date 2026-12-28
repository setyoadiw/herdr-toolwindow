// Settings every view of this mod shares. (localStorage is separate for each view,
// so what one tab stores there no other tab ever sees.) They survive a restart.
import { shared, setShared } from "herdr";

export const kept = (key, usual) => shared(`toolwindow-git.${key}`) ?? usual;
// False when Herdr won't store it, such as when it's too large.
export function keep(key, value) { try { setShared(`toolwindow-git.${key}`, value); return true; } catch { return false; } }
