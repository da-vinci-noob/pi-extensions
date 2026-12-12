# Model Picker Prices

Open `/model` to browse by provider and compare prices before switching models. Use **↑/↓** to choose a provider, **Enter** or **→** to move to its models, and **←** to return to providers. You can also type a model name to search.

## Installation

Once published, run this in your terminal:

```sh
pi install npm:@da-vinci-noob/pi-model-picker-prices
```

Then run `/reload` inside Pi.

**What you'll see:** A row like `$0.5/2` means $0.50 per million input tokens and $2 per million output tokens. The selected model's details also show catalog cache rates and higher-priced token tiers when available. `—` means no input or output price is listed; it does not confirm the model is free. The screenshot uses a synthetic provider and prices.

![Pi model picker with a provider sidebar, per-million prices beside two sample models, and a selected model's cache rate below.](screenshot.png)

## How it works

```mermaid
flowchart TD
    Open["Open /model"] --> Browse["Browse by provider or search by model name"]
    Browse --> Compare["Compare input and output rates per million tokens"]
    Compare --> Details["Highlight a model to see cache rates and tiers"]
    Details -->|Enter| Select["Select the highlighted model"]
```
