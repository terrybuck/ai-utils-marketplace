import { testSkillPluginPackaging } from "../../../scripts/tests/skill-plugin-packaging.mjs";

await testSkillPluginPackaging({
  root: new URL("../", import.meta.url),
  name: "linkedin-posts",
  skills: ["./skills/linkedin-posts"],
});
