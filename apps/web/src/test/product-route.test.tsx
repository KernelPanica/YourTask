import { isTaskLoginScreen } from "@yourtask/contracts";
import { expect, test } from "vitest";
import { productDestination } from "../features/progress/ProductRoute";

const workspace = "https://dash.example.com/products";

test("saved Task product links survive sign-in and retain the selected Dash panel and journal filters", () => {
  expect(isTaskLoginScreen("/products")).toBe(true);
  expect(isTaskLoginScreen("/products/release_2")).toBe(true);
  expect(isTaskLoginScreen("/products/product-a/events")).toBe(false);
  expect(productDestination(workspace, undefined, "?panel=stages")).toBe(workspace);
  expect(productDestination(workspace, "game-1", "?panel=stages&release=build_1")).toBe(
    workspace + "/game-1?panel=stages&release=build_1",
  );
  expect(productDestination(workspace, "game-1", "?source=git&entry=e1&stage=s1&other=extra")).toBe(
    workspace + "/game-1?stage=s1&entry=e1&source=git",
  );
  expect(productDestination(workspace, "another/path", "?source=git")).toBe(workspace);
  expect(productDestination(workspace, "game-1", "?panel=stages&release=r2", "#entry-4")).toBe(
    workspace + "/game-1?panel=stages&release=r2#entry-4",
  );
  expect(productDestination(workspace, "game-1", "?other=private", "#token=private")).toBe(workspace + "/game-1");
});
