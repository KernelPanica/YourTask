import { useState } from "react";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { Button, CreateRecordForm, OptionPicker } from "@yourworkspace/ui";

it("uses icon slots in closed and expanded states, skips disabled options and cancels keyboard edits", async () => {
  const user = userEvent.setup();
  const change = vi.fn();
  render(
    <OptionPicker
      label="Space"
      value="a"
      onChange={change}
      options={[
        { value: "a", label: "Alpha", icon: <span data-testid="icon">A</span> },
        { value: "b", label: "Beta", disabled: true },
        { value: "c", label: "Gamma", icon: <span>G</span> },
      ]}
    />,
  );
  const trigger = screen.getByRole("combobox", { name: "Space" });
  expect(within(trigger).getByTestId("icon")).toBeTruthy();
  await user.click(trigger);
  expect(within(screen.getByRole("listbox")).getByTestId("icon")).toBeTruthy();
  await user.keyboard("{ArrowDown}{Escape}");
  expect(change).not.toHaveBeenCalled();
  await user.keyboard("{Enter}{ArrowDown}{Enter}");
  expect(change).toHaveBeenLastCalledWith("c");
  expect(trigger).toHaveFocus();
  await user.keyboard("{Enter}{Home}{Tab}");
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(change).toHaveBeenCalledTimes(1);
});

it("retains title and selectors after a failed submit and retries the same draft", async () => {
  const user = userEvent.setup();
  const submitted = vi.fn();
  function Draft() {
    const [title, setTitle] = useState("");
    const [space, setSpace] = useState("a");
    const [error, setError] = useState<string | null>(null);
    return (
      <CreateRecordForm
        label="Create"
        titleField={{ label: "Title", value: title, onChange: setTitle, required: true }}
        error={error}
        selectors={
          <OptionPicker
            label="Space"
            value={space}
            onChange={setSpace}
            options={[
              { value: "a", label: "Alpha" },
              { value: "b", label: "Beta" },
            ]}
          />
        }
        onSubmit={(event) => {
          event.preventDefault();
          submitted({ title, space });
          setError("Could not save. Try again.");
        }}
        actions={<Button type="submit">Create</Button>}
      />
    );
  }
  render(<Draft />);
  await user.type(screen.getByLabelText("Title"), "Release checklist");
  await user.click(screen.getByRole("combobox"));
  await user.click(screen.getByRole("option", { name: "Beta" }));
  await user.click(screen.getByRole("button", { name: "Create" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Could not save");
  expect(screen.getByLabelText("Title")).toHaveValue("Release checklist");
  expect(screen.getByRole("combobox")).toHaveTextContent("Beta");
  await user.click(screen.getByRole("button", { name: "Create" }));
  expect(submitted).toHaveBeenNthCalledWith(2, { title: "Release checklist", space: "b" });
});

it("closes an expanded picker and locks all fields while creation is pending", async () => {
  const user = userEvent.setup();
  const change = vi.fn();
  function Form({ pending }: { pending: boolean }) {
    return (
      <CreateRecordForm
        label="Create"
        pending={pending}
        selectors={
          <OptionPicker
            label="Type"
            value="task"
            onChange={change}
            options={[
              { value: "task", label: "Task" },
              { value: "bug", label: "Bug" },
            ]}
          />
        }
        actions={
          <Button type="submit" loading={pending}>
            Create
          </Button>
        }
      />
    );
  }
  const view = render(<Form pending={false} />);
  await user.click(screen.getByRole("combobox"));
  expect(screen.getByRole("listbox")).toBeTruthy();
  view.rerender(<Form pending />);
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(screen.getByRole("combobox")).toBeDisabled();
  expect(change).not.toHaveBeenCalled();
});
