// Pieces the panels share.
import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { settings, theme } from "herdr";

export const icon = name => `mods/workspace-chrome/${name}.svg`, own = name => `mods/toolwindow-git/${name}.svg`;
// A node of the layout, by id.
export const findNode = (node, id) => !node ? null : node.id === id ? node : (node.children ?? []).reduce((hit, child) => hit ?? findNode(child, id), null);
// JetBrains' own file icons (filetypes/NOTICE.md): the first test that fits the name.
const TYPES = [
  [/^\.(git|docker|npm|eslint|prettier|helm)ignore$/, "ignored"],
  [/^go\.(mod|work)$/, "xml"],
  [/^(dockerfile|docker-compose|compose\.ya?ml$)|\.dockerfile$/, "docker"],
  [/\.gradle\.kts$/, "kotlinGradleScript"],
  [/\.kts$/, "kotlinScript"],
  [/\.gradle$|^gradlew/, "gradle"],
  [/^\.editorconfig$/, "editorConfig"],
  [/^manifest\.mf$/, "manifest"],
  [/^cargo\.(toml|lock)$|\.rs$/, "cargo"],
  [/\.schema\.json$/, "jsonSchema"],
  [/\.(json|jsonc|json5|webmanifest|map)$|^\.(prettierrc|eslintrc|babelrc)$/, "json"],
  [/\.(md|mdx|markdown)$/, "markdown"],
  [/\.(xml|iml|xsd|xsl|plist)$/, "xml"],
  [/\.html?$/, "html"],
  [/\.(css|scss|sass|less)$/, "css"],
  [/\.(ts|mts|cts)$/, "typeScript"],
  [/\.(js|mjs|cjs)$/, "javaScript"],
  [/\.[jt]sx$/, "react"],
  [/\.vue$/, "vue"],
  [/\.ya?ml$/, "yaml"],
  [/\.toml$/, "toml"],
  [/\.(properties|ini)$/, "properties"],
  [/\.(conf|cfg)$/, "config"],
  [/\.[ct]sv$/, "csv"],
  [/\.(sh|bash|zsh|fish|bat|cmd|ps1)$/, "shell"],
  [/\.(sql|db|sqlite3?)$/, "sql"],
  [/\.(png|jpe?g|gif|webp|ico|bmp|svg|avif)$/, "image"],
  [/\.(ttf|otf|woff2?|eot)$/, "font"],
  [/\.(zip|jar|war|tar|t?gz|bz2|xz|7z|rar)$/, "archive"],
  [/\.(patch|diff)$/, "patch"],
  [/\.(http|rest)$/, "http"],
  [/\.(graphql|gql)$/, "graphql"],
  [/\.(tf|tfvars)$/, "terraform"],
  [/\.go$/, "go"],
  [/\.pyi?$/, "python"],
  [/\.ipynb$/, "jupyter"],
  [/\.java$/, "java"],
  [/\.class$/, "javaClass"],
  [/\.kt$/, "kotlin"],
  [/\.groovy$/, "groovy"],
  [/\.swift$/, "swiftLang"],
  [/\.php$/, "php"],
  [/\.rb$|^(gem|rake)file$/, "ruby"],
  [/\.dart$/, "dart"],
  [/\.lua$/, "lua"],
  [/\.zig$/, "zig"],
  [/\.scala$/, "scala"],
  [/\.prisma$/, "prisma"],
  [/\.cs$/, "Csharp"],
  [/\.c$/, "c"],
  [/\.(cc|cpp|cxx)$/, "cpp"],
  [/\.(h|hpp)$/, "h"],
  [/\.p[lm]$/, "perl"],
  [/\.(puml|mmd|drawio)$/, "diagram"],
  [/\.(exe|dll|so|dylib|bin|o|a|pyc|wasm|dat|lockb)$/, "unknown"],
  [/\.|^(readme|licen[cs]e|copying|notice|authors|changelog|makefile|procfile|codeowners|justfile|jenkinsfile|vagrantfile)$/, "text"],
];
// Each comes in two versions, for dark and light themes.
function dark() {
  const hex = /^#([0-9a-f]{6})/i.exec(String(theme().background))?.[1];
  if (!hex) return true;
  const [r, g, b] = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16));
  return r * 0.3 + g * 0.6 + b * 0.1 < 128;
}
const picture = kind => image(`mods/toolwindow-git/filetypes/${kind}${dark() ? "_dark" : ""}.svg`).size(16).flex_none();
export function fileIcon(name) { const lower = name.toLowerCase(); return picture(TYPES.find(([test]) => test.test(lower))?.[1] ?? "unknown"); }
export const folderIcon = root => picture(root ? "module" : "folder");

export function checkBox(id, state, go, t) {
  return div().id(id).size(14).flex_none().flex().items_center().justify_center().rounded(3).border_1().border_color(state === "none" ? t.input : t.accent)
    .when(state === "all", e => e.bg(t.accent).child(svg(icon("check")).size(10).text_color(t.accent_foreground)))
    .when(state === "some", e => e.child(div().w(7).h(2).bg(t.accent)))
    .on_click((_e, cx) => { cx.stop_propagation(); go(cx); });
}

// menu: { items, x, y }. An item is [label, action, enabled, checked], or null for
// a divider; `checked` (true or false) leaves room for a tick.
export function menuView(menu, size, close, t) {
  const { items, x, y } = menu, width = Math.min(250, size.width - 12), height = items.reduce((n, item) => n + (item ? 27 : 9), 12);
  return div().id("menu-back").absolute().inset_0().on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); close(cx); })
    .child(v_flex().absolute().left(Math.max(4, Math.min(x, size.width - width - 6))).top(Math.max(4, Math.min(y, size.height - height - 6))).w(width).p(5).rounded(8).bg(t.popover).border_1().border_color(t.border).shadow_lg()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .children(items.map((item, i) => {
        if (!item) return div().h(9).flex_none().flex().items_center().child(div().w_full().h(1).bg(t.border));
        const [label, go, on = true, checked] = item;
        return h_flex().id(`m-${i}`).h(27).flex_none().px(8).gap(7).items_center().rounded(5).when(!on, e => e.text_color(t.dim))
          .when(on, e => e.cursor_pointer().hover(s => s.bg(t.hover)).on_click((_e, cx) => { close(cx); go(cx); cx.notify(); }))
          .when(checked !== undefined, e => e.child(div().size(12).flex_none().when(checked === true, e => e.child(svg(icon("check")).size(12).text_color(t.accent)))))
          .child(div().flex_1().min_w(0).truncate().child(label));
      })));
}
