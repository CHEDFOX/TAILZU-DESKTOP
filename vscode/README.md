# Xode for VS Code

Xode beside your code. Talk a change over, approve its plan, and the work comes back into your folder.

- **Open Xode** from the status bar, in this project's folder.
- **Ask Xode About This** on a selection or a file: its name and lines are put at Xode's prompt, for you to finish.
- **Fix With Xode** on a problem: the problem's words are put at the prompt. Press Enter to send them.

Nothing is sent until you press Enter.

It uses `xode`, the terminal tool, which needs Node.js 20 or newer:

```
npm install -g @xooteqlab/xode
```

If it isn't on your computer yet, the first click offers to install it. Set `xode.path` if it is somewhere unusual.
