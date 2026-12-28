import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { readNavigation, selectedBoards, useNavigationPreferences } from "../features/navigation/preferences";
function Controls({ id }: { id: string }) {
  const [prefs, update] = useNavigationPreferences(id);
  return (
    <>
      <output aria-label="favorites">{prefs.favorites.join(",")}</output>
      <button onClick={() => update({ favorites: ["visible", "revoked"], start: "mine" })}>Save</button>
    </>
  );
}
test("account preferences never project absent or revoked board metadata and survive account switching", () => {
  const view = render(<Controls id="nav-one" />);
  fireEvent.click(screen.getByText("Save"));
  expect(screen.getByLabelText("favorites")).toHaveTextContent("visible,revoked");
  view.rerender(<Controls id="nav-two" />);
  expect(screen.getByLabelText("favorites")).toBeEmptyDOMElement();
  view.rerender(<Controls id="nav-one" />);
  expect(screen.getByLabelText("favorites")).toHaveTextContent("visible,revoked");
  expect(selectedBoards([{ id: "visible", name: "Allowed" }], ["revoked", "visible"])).toEqual([
    { id: "visible", name: "Allowed" },
  ]);
  expect(selectedBoards([], ["visible"])).toEqual([]);
});
test("malformed and blocked storage preserve usable account-local navigation", () => {
  expect(readNavigation("broken").start).toBe("last");
  expect(readNavigation('{"favorites":["a","a",1],"start":"bad"}').favorites).toEqual(["a"]);
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw Error("blocked");
  });
  const view = render(<Controls id="nav-blocked" />);
  fireEvent.click(screen.getByText("Save"));
  expect(screen.getByLabelText("favorites")).toHaveTextContent("visible,revoked");
  view.rerender(<Controls id="nav-blocked-other" />);
  expect(screen.getByLabelText("favorites")).toBeEmptyDOMElement();
});
