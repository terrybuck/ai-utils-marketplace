import { testSkillPluginPackaging } from "../../../scripts/tests/skill-plugin-packaging.mjs";

await testSkillPluginPackaging({
  root: new URL("../", import.meta.url),
  name: "user-interaction",
  skills: [
    "./skills/humans_are_dumb",
    "./skills/I_make_no_assumptions",
    "./skills/presenting-options",
    "./skills/human-readable",
  ],
  docs: ["README.md"],
});
