import { useState } from "react";
import { Button, Drawer, Disclosure } from "@yourworkspace/ui";
import "@yourworkspace/ui/styles.css";

export function SettingsDrawer() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)} aria-haspopup="dialog">Настроить</Button>
      <Drawer open={open} onClose={() => setOpen(false)} title="Вид доски" closeLabel="Закрыть">
        <Disclosure label="Быстрые фильтры">
          <label><input type="checkbox" /> Показывать только мои карточки</label>
        </Disclosure>
      </Drawer>
    </>
  );
}
