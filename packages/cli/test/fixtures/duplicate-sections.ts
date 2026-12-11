import { definePlugin } from "@operad-io/engine";

export default definePlugin({
  name: "duplicate-sections",
  kind: "domain",
  version: "0.0.0",
  objects: [{ name: "item" }],
  views: {
    item: {
      row: (object) => ({ id: object.id, title: object.id, state: "open" }),
      sections: () => [
        { id: "main", title: "Main" },
        { id: "MAIN", title: "Upper" },
      ],
      load: (_ctx, _object, section) => ({ markdown: `read ${section}` }),
    },
  },
});
