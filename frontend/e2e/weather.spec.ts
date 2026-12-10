import { expect, test, type Jarvis } from "./fixtures";

interface WeatherBody {
  set: boolean;
  source: string;
  forecast: { place: string; summary: string; unit: string } | null;
}
const weather = (jarvis: Jarvis) => jarvis.api<WeatherBody>("GET", "/weather");

test.describe("weather", () => {
  test("Today shows the weather, and a tap has Jarvis say the forecast", async ({ jarvis, page }) => {
    await jarvis.open("/");
    const body = await weather(jarvis);
    expect(body.source).toBe("demo");
    const chip = page.getByRole("button", { name: /Today in Manila, Philippines/ });
    await expect(chip).toBeVisible();
    await expect(chip).toContainText("°C");
    await chip.click();
    await jarvis.replied();
    await expect(jarvis.log.getByText(body.forecast!.summary.split(".")[0]!)).toBeVisible();
    // The forecast also comes as a card: morning, afternoon and evening.
    for (const part of ["morning", "afternoon", "evening"]) await expect(jarvis.log.getByText(part, { exact: true }).last()).toBeVisible();
  });

  test("the update for the day includes the weather, straight after the greeting", async ({ jarvis }) => {
    await jarvis.open("/");
    await jarvis.ask("What is my update for the day?");
    const reply = await jarvis.log.locator("p.whitespace-pre-wrap").last().innerText();
    expect(reply).toMatch(/^Good \w+(, [^.]+)?\. Today in Manila, Philippines: /);
  });

  test("a place is chosen in Settings, its unit can change, and turning it off removes the weather", async ({ jarvis, page }) => {
    await jarvis.open("/settings");
    const panel = page.locator("#weather");
    await expect(panel.getByText("Manila, Philippines")).toBeVisible();
    await expect(panel.getByText(/the weather is made up/)).toBeVisible();

    await panel.getByRole("button", { name: "Change" }).click();
    await panel.getByLabel("Find your town").fill("ben");
    await panel.getByRole("list", { name: "Matching places" }).getByRole("button", { name: "Bengaluru, Karnataka, India" }).click();
    await expect(panel.getByText("Bengaluru, Karnataka, India")).toBeVisible();
    await expect.poll(async () => (await weather(jarvis)).forecast?.place).toBe("Bengaluru, Karnataka, India");

    await panel.getByText("Fahrenheit (°F)").click();
    await expect.poll(async () => (await weather(jarvis)).forecast?.unit).toBe("fahrenheit");
    await jarvis.go("Today");
    await expect(page.getByRole("button", { name: /Today in Bengaluru/ })).toContainText("°F");

    await jarvis.go("Settings");
    await page.locator("#weather").getByRole("button", { name: "Turn off" }).click();
    await expect(page.locator("#weather").getByLabel("Find your town")).toBeVisible();
    await expect.poll(async () => (await weather(jarvis)).set).toBe(false);
    await jarvis.go("Today");
    await expect(page.getByRole("button", { name: /Ask Jarvis about the weather/ })).toHaveCount(0);
    await jarvis.ask("How is the weather like?");
    await expect(jarvis.log.getByText(/Choose your town in Settings, under Weather/)).toBeVisible();
    // Every change is on the record, without the place itself.
    const changes = (await jarvis.audit()).filter((r) => r.name === "settings_changed");
    expect(changes.length).toBeGreaterThanOrEqual(3);
    expect(JSON.stringify(changes)).not.toContain("Bengaluru");
  });
});
