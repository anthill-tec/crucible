// Steps for the-workspace-tabs-stand-in-two-groups-on-every-band.feature.
//
// Reuses seeding.steps.ts ("a project named … is registered"),
// pane-scroll.steps.ts ("the viewport is …") and navigation.steps.ts ("I open
// the workspace for that project"). A group is found by its role and its
// accessible name, as a screen reader finds it; its label by its words inside
// it, as the eye finds it.
import { expect } from "@playwright/test";
import { Step } from "./world.ts";

Step("the workspace's tab group {string} is named and holds {string}", async ({ page }, name: string, tabs: string) => {
  const band = page.getByTestId("workspace-tabs");
  await expect(band).toBeVisible();
  const group = band.getByRole("group", { name, exact: true });
  await expect(group, `the band holds one group named ${name} to a screen reader`).toHaveCount(1);
  await expect(group).toHaveAttribute("data-testid", "workspace-tab-group");
  await expect(group.getByText(name, { exact: true }), `the ${name} group is named to the eye`).toBeVisible();
  await expect(group.getByTestId("workspace-tab")).toHaveText(tabs.split(", "));
});
