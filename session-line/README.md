# Session Line

Session Line is an OMP-inspired status bar for Pi. If you manually installed its former `omp-status-bar/` directory, remove that copy before enabling Session Line.

## Installation

Once published, run this in your terminal:

```sh
pi install npm:@da-vinci-noob/pi-session-line
```

Then run `/reload` inside Pi.

After `/reload`, this replaces the footer in Pi's terminal UI. There's no command to run. The footer shows the active model with its thinking level in brackets (for example, `Example Reasoner [high]`), working directory, Git branch, context usage, and approximate cost when available. `[off]` means thinking is disabled. Other extension statuses, such as the advisor indicator, appear below it.

**What you'll see:** The session title sits in the editor's top border. In an untitled session, the extension may send an excerpt of the first substantive prompt to the active model in a separate call to generate that title.

![Pi editor with the session title in its top border and the model with its thinking level, project directory, and context window in the footer.](screenshot.png)

## How it works

```mermaid
sequenceDiagram
    actor User
    participant Pi
    participant Model as Active model
    Pi-->>User: Show model, thinking level, project, and context in the footer
    User->>Pi: Submit the first substantive prompt
    opt Session is untitled and title generation is available
        Pi-)Model: Request a title using a prompt excerpt
        Model-->>Pi: Return a candidate title
        Pi-->>User: Show an accepted title in the editor border
    end
```
