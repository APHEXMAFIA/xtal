# XTAL on the M5Stack Basic v2.7

## 1. What it does

Shows your XTAL prices, cash and holdings, updated about every 5 seconds. The label above each button says what it does:

| Page | Left | Middle | Right |
| --- | --- | --- | --- |
| Prices | Ask | Next coin | Chatter |
| Ask Claude | Ask the marked question | Next question | Prices |
| Answer | Questions | | Prices |
| Chatter | Ask | | Prices |

**Ask Claude** sends one ready-made question to XTAL. XTAL gives Claude your balances and the market's prices, but not your name, and sends back a short answer. Claude's picks are guesses. The Claude key stays on XTAL's server. Each player can ask 50 questions a day, and everyone together 500. To add or change a question, edit [`lib/device-questions.ts`](../../lib/device-questions.ts) and deploy XTAL; the M5Stack picks it up without new firmware.

**Chatter** is made up: AI-written posts like the ones on the site, picked by how the prices moved in the last minute.

**This version cannot trade.** It only reads your wallet and asks questions. There is no code in it that places an order.

**Known gap:** if XTAL's school-hours closure is switched on, the device keeps showing the last prices as if the market were open. XTAL does not tell the device about that closure. A normal pause does show, as "Trading halted".

## 2. Set up

1. On xtal-market.com, open **Settings**, then **Connect an AI / API keys**. Type `M5Stack` as the key name. Leave "Allow this AI to place Buy and Sell trades on my behalf" **unticked**. Click **Create API key** and copy the key, because it is shown only once.
2. Open Terminal. Install PlatformIO if `pio --version` does not work ([instructions](https://docs.platformio.org/en/latest/core/installation/index.html)).
3. Go to this folder and make your private settings file:

   ```sh
   cd ~/xtal-market-feed/firmware/m5stack
   cp src/secrets.example.h src/secrets.h
   open -e src/secrets.h
   ```

4. Fill in the Wi-Fi name, Wi-Fi password and key, then save. Use a **2.4 GHz** network; the device cannot see 5 GHz ones. Git ignores `secrets.h`. Never share it. The built files in `.pio` contain the same key and password, so never share those either.

## 3. Wipe it and load XTAL

> **Erasing cannot be undone.** It removes everything in the M5Stack's flash, including the factory demo. M5Stack's own M5Burner app can [put the factory firmware back](https://docs.m5stack.com/en/guide/restore_factory/m5core).
>
> **This does not touch your Mac's storage.** Every command that talks to the device uses a serial port, a name starting with `/dev/cu.`. Never use a name containing `disk`, and never use Disk Utility for this.

Do the steps in order, in the same folder. Stop if one fails. Never add `--force`.

**Step 1. Build first**, so you know the new firmware is ready before anything is erased. The first time also downloads the tools used below.

```sh
pio run -e m5stack
```

It must end with `SUCCESS`.

**Step 2. Find the port.** Take out any microSD card and unplug the M5Stack. Run this, plug the M5Stack in with a USB data cable, then run it again:

```sh
ls /dev/cu.*
```

The name that appears only the second time is the M5Stack. In every command below, replace `/dev/cu.YOUR-PORT` with it. Until you do, the commands just fail. If nothing new appears, try another cable, then the CH9102 driver from the [M5Stack page](https://docs.m5stack.com/en/core/basic_v2.7).

**Step 3. Check the chip.** This only reads.

```sh
~/.platformio/packages/tool-esptool/esptool --chip esp32 --port /dev/cu.YOUR-PORT --after no-reset flash-id
```

Continue only if it connects to an **ESP32** (not an ESP32-S3, C3 or other version) and says **Detected flash size: 16MB**. Otherwise it is the wrong device or the wrong port.

**Step 4. Check the one-time settings (eFuses).** `summary` only reads. Do not run any `espefuse` command with `burn`, `protect` or `set` in its name: those changes are permanent.

```sh
~/.platformio/packages/tool-esptool/espefuse --chip esp32 --port /dev/cu.YOUR-PORT --after no-reset summary
```

| Line | Normal | Anything else means |
| --- | --- | --- |
| `FLASH_CRYPT_CNT` | `0` | Flash encryption is on, or was turned on before |
| `ABS_DONE_0`, `ABS_DONE_1` | `False` | Secure boot is on: the chip accepts only firmware approved by whoever set it up |
| `BLOCK1`, `BLOCK2` | all `00` | Someone stored a flash encryption or secure boot key |
| `UART_DOWNLOAD_DIS` | `False` | Loading over USB is turned off (you would probably not be able to connect at all) |

If any of these is not normal, **stop and do not erase**. Someone set this device up in a special way, and this firmware may not run on it.

**Step 5. Erase the whole flash.** This is the step that cannot be undone.

```sh
~/.platformio/packages/tool-esptool/esptool --chip esp32 --port /dev/cu.YOUR-PORT --after no-reset erase-flash
```

`--after no-reset` keeps the chip waiting in its built-in loader instead of starting up. Do not unplug it or press its buttons.

**Step 6. Check that it is empty.** The chip works out a checksum of its whole 16 MB, and esptool compares it with the checksum of a blank file. One byte that is not blank makes it fail.

```sh
python3 -c "open('/tmp/m5stack-blank.bin', 'wb').write(b'\xff' * 0x1000000)" &&
~/.platformio/packages/tool-esptool/esptool --chip esp32 --port /dev/cu.YOUR-PORT --after no-reset verify-flash 0 /tmp/m5stack-blank.bin
```

It must say `Verification successful`. If it says `Verification failed`, go back to step 5. If it fails a second time, stop: do not load anything. If it says neither, nothing was checked, so run it again.

(Copying all 16 MB back with `read-flash` also works in principle, but the USB connection dropped partway on the device this was tested with.)

**Step 7. Load XTAL.**

```sh
pio run -e m5stack -t upload --upload-port /dev/cu.YOUR-PORT
```

The M5Stack restarts and runs XTAL.

**Step 8. Check what was written** against the files you built:

```sh
~/.platformio/packages/tool-esptool/esptool --chip esp32 --port /dev/cu.YOUR-PORT verify-flash \
  0x1000 .pio/build/m5stack/bootloader.bin \
  0x8000 .pio/build/m5stack/partitions.bin \
  0xe000 ~/.platformio/packages/framework-arduinoespressif32/tools/partitions/boot_app0.bin \
  0x10000 .pio/build/m5stack/firmware.bin
```

It must say `Verification successful` for all four files.

## 4. What the wipe covers

**Erased:** the whole 16 MB flash. That is where the startup program (bootloader), the partition table, the apps and the saved settings live. If step 6 says `Verification successful`, no old program is left there to run.

**Not erased:**

- **The ESP32's boot ROM.** It is [part of the chip and cannot be modified](https://docs.espressif.com/projects/esp-idf/en/stable/esp32/api-guides/startup.html), by you or by an earlier owner.
- **eFuses.** These are one-time switches in the chip. Once set, a bit [cannot be cleared](https://docs.espressif.com/projects/esp-idf/en/stable/esp32/api-reference/system/efuse.html). That is why step 4 looks at them.
- **A microSD card.** It is separate storage. Keep it out, or erase it separately.
- **The USB serial chip** (CH9102). It is a separate part, and these steps do not change or check it.

The old software can still run when you first plug the device in, before step 3. From then on, the commands ask the chip to wait in its built-in loader instead of starting it.

## 5. If you lose it

Anyone holding the device can read the key and Wi-Fi password out of its flash. In XTAL **Settings**, find `M5Stack` under **Active keys** and click **Revoke**. Change your Wi-Fi password too.
