import { cardAction, MUTATING, type CardTypeDef } from "@chlorofil-os/core";
import { isPlainObject } from "./shared";

export const CHECKITEM_TYPE = "season-checkitem" as const;

export interface CheckItemData {
  readonly done: boolean;
}

export const checkitemType: CardTypeDef<CheckItemData> = {
  type: CHECKITEM_TYPE,
  label: "Checklist Item",
  icon: { name: "square-check" },
  leaf: true,
  acceptsChildren: false,
  allowedParents: ["season-task"],
  defaultData: () => ({ done: false }),
  isValid(data: unknown): data is CheckItemData {
    return isPlainObject(data) && typeof data["done"] === "boolean";
  },
  summarize(data) {
    return {
      text: "",
      status: {
        label: data.done ? "Done" : "Todo",
        tone: data.done ? "success" : "neutral",
      },
      facts: {
        "season.done": data.done,
      },
    };
  },
  describe(data) {
    return data.done ? "done" : "todo";
  },
  actions: {
    toggle: cardAction<CheckItemData, {
      readonly type: "object";
      readonly properties: Readonly<Record<string, never>>;
      readonly additionalProperties: false;
    }>({
      title: "Toggle checklist item",
      description: "Flips the checklist item between done and not done.",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      annotations: MUTATING,
      run(data) {
        const next: CheckItemData = { done: !data.done };
        return { data: next, result: { done: next.done } };
      },
    }),
  },
  views: {
    thumbnail: () => import("../views/checkitem/CheckItemThumbnail"),
    full: () => import("../views/checkitem/CheckItemFull"),
  },
};
