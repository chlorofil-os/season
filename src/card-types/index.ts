import { registerCardType, type CardTypeDef } from "@chlorofil-os/core";
import { checkitemType } from "./checkitem";
import { cycleType } from "./cycle";
import { focusType } from "./focus";
import { focusSectionType } from "./focusSection";
import { listType } from "./list";
import { meType } from "./me";
import { permissionsType } from "./permissions";
import { registerAll } from "./shared";
import { taskType } from "./task";

export { CHECKITEM_TYPE, checkitemType, type CheckItemData } from "./checkitem";
export { CYCLE_TYPE, cycleType, type CycleData } from "./cycle";
export { FOCUS_TYPE, focusType, type FocusData } from "./focus";
export {
  FOCUS_SECTION_TYPE,
  focusSectionType,
  type FocusSectionData,
} from "./focusSection";
export { LIST_TYPE, listType, type ListData } from "./list";
export { ME_TYPE, meType, type MeData } from "./me";
export { PERMISSIONS_TYPE, permissionsType, type PermissionsData } from "./permissions";
export { TASK_TYPE, taskType, type TaskData } from "./task";
export * from "./shared";

const SEASON_TYPES = [
  taskType,
  checkitemType,
  listType,
  cycleType,
  focusType,
  focusSectionType,
  meType,
  permissionsType,
] as const;

/**
 * Registers the seven Season card types and the `season-permissions` prototype. All or nothing: if one registration throws, the ones
 * already registered are removed before the error is rethrown. Returns the remover.
 */
export function registerSeasonCardTypes(): () => void {
  return registerAll(SEASON_TYPES.map((def) => () => registerCardType(def as CardTypeDef)));
}
