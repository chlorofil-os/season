import { describe, expect, it } from "vitest";
import dynamicIconImports from "lucide-react/dynamicIconImports";
import { checkitemType } from "../checkitem";
import { cycleType } from "../cycle";
import { focusType } from "../focus";
import { listType } from "../list";
import { taskType } from "../task";

// ChloroFilOS loads a card type's icon by name from lucide's dynamicIconImports map and shows a "?"
// (FileQuestion) for any name that map lacks. Deprecated lucide aliases such as "check-circle-2" are
// not in it, so every Season type must use a canonical name.
describe("card type icons", () => {
  for (const def of [taskType, checkitemType, listType, cycleType, focusType]) {
    it(`${def.type} uses an icon name lucide can load`, () => {
      const icon = def.icon as { name?: string } | undefined;
      expect(icon?.name, `${def.type} has a named icon`).toBeTypeOf("string");
      expect(Object.hasOwn(dynamicIconImports, icon!.name!)).toBe(true);
    });
  }
});
