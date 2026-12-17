import { describe, expect, it, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { TerminalSelectionToolbar } from "./terminal-selection-toolbar";
import { useAIStore } from "@/store/ai-store";

vi.mock("@/lib/sound", () => ({
  playSound: vi.fn(),
  SoundType: { Click: "click" },
}));

vi.mock("@/i18n", () => ({
  useTranslation: () => ({
    t: (key: string) => {
      const map: Record<string, string> = {
        tm_copy: "复制",
        tm_copied: "已复制",
        status_copied: "已复制",
        tm_paste_to_shell: "粘贴至终端",
        tm_search: "搜索",
        tm_web_search: "网页搜索",
      };
      return map[key] || key;
    },
  }),
}));

describe("TerminalSelectionToolbar", () => {
  afterEach(cleanup);

  it("does not render when visible is false or selectedText is empty", () => {
    const { container, rerender } = render(
      <TerminalSelectionToolbar
        visible={false}
        x={100}
        y={100}
        selectedText="hello"
        onClose={vi.fn()}
        onCopy={vi.fn()}
        onPasteSelection={vi.fn()}
        onSearch={vi.fn()}
      />
    );
    expect(container.firstChild).toBeNull();

    rerender(
      <TerminalSelectionToolbar
        visible={true}
        x={100}
        y={100}
        selectedText=""
        onClose={vi.fn()}
        onCopy={vi.fn()}
        onPasteSelection={vi.fn()}
        onSearch={vi.fn()}
      />
    );
    expect(container.firstChild).toBeNull();
  });

  it("renders buttons correctly when visible with text", () => {
    render(
      <TerminalSelectionToolbar
        visible={true}
        x={150}
        y={200}
        selectedText="error 404"
        onClose={vi.fn()}
        onCopy={vi.fn()}
        onPasteSelection={vi.fn()}
        onSearch={vi.fn()}
      />
    );

    expect(screen.getByRole("button", { name: "复制" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "粘贴至终端" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "搜索" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "网页搜索" })).toBeTruthy();
  });

  it("handles copy action and closes toolbar immediately like context menu", () => {
    const onCopy = vi.fn();
    const onClose = vi.fn();

    render(
      <TerminalSelectionToolbar
        visible={true}
        x={150}
        y={200}
        selectedText="test string"
        onClose={onClose}
        onCopy={onCopy}
        onPasteSelection={vi.fn()}
        onSearch={vi.fn()}
      />
    );

    const copyBtn = screen.getByRole("button", { name: "复制" });
    fireEvent.click(copyBtn);

    expect(onCopy).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("已复制")).toBeNull();
  });

  it("handles paste to shell action", () => {
    const onPasteSelection = vi.fn();
    const onClose = vi.fn();

    render(
      <TerminalSelectionToolbar
        visible={true}
        x={150}
        y={200}
        selectedText="docker ps"
        onClose={onClose}
        onCopy={vi.fn()}
        onPasteSelection={onPasteSelection}
        onSearch={vi.fn()}
      />
    );

    const pasteBtn = screen.getByRole("button", { name: "粘贴至终端" });
    fireEvent.click(pasteBtn);

    expect(onPasteSelection).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("handles search action", () => {
    const onSearch = vi.fn();
    const onClose = vi.fn();

    render(
      <TerminalSelectionToolbar
        visible={true}
        x={150}
        y={200}
        selectedText="keyword"
        onClose={onClose}
        onCopy={vi.fn()}
        onPasteSelection={vi.fn()}
        onSearch={onSearch}
      />
    );

    const searchBtn = screen.getByRole("button", { name: "搜索" });
    fireEvent.click(searchBtn);

    expect(onSearch).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("handles explain shell action and opens assistant", () => {
    const onClose = vi.fn();
    const openExplainShellSpy = vi.fn();
    useAIStore.setState({ openExplainShell: openExplainShellSpy, enableAiGlobal: true });

    render(
      <TerminalSelectionToolbar
        visible={true}
        x={150}
        y={200}
        selectedText="cat access.log | awk '{print $1}' | sort | uniq -c"
        onClose={onClose}
        onCopy={vi.fn()}
        onPasteSelection={vi.fn()}
        onSearch={vi.fn()}
      />
    );

    const explainBtn = screen.getByTestId("selection-toolbar-explain-shell");
    fireEvent.click(explainBtn);

    expect(openExplainShellSpy).toHaveBeenCalledWith("cat access.log | awk '{print $1}' | sort | uniq -c");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("safely clamps toolbar within viewport when selection coordinates exceed window boundaries", () => {
    const { container, rerender } = render(
      <TerminalSelectionToolbar
        visible={true}
        x={3000}
        y={4000}
        selectedText="curl https://example.com"
        onClose={vi.fn()}
        onCopy={vi.fn()}
        onPasteSelection={vi.fn()}
        onSearch={vi.fn()}
      />
    );

    const toolbar = container.querySelector('[role="toolbar"]') as HTMLElement;
    expect(toolbar).toBeTruthy();
    const left1 = parseFloat(toolbar.style.left);
    const top1 = parseFloat(toolbar.style.top);
    expect(left1).toBeLessThanOrEqual(window.innerWidth);
    expect(left1).toBeGreaterThanOrEqual(0);
    expect(top1).toBeLessThanOrEqual(window.innerHeight);
    expect(top1).toBeGreaterThanOrEqual(0);

    // Negative coordinates (dragged out to the left or top)
    rerender(
      <TerminalSelectionToolbar
        visible={true}
        x={-500}
        y={-500}
        selectedText="curl https://example.com"
        onClose={vi.fn()}
        onCopy={vi.fn()}
        onPasteSelection={vi.fn()}
        onSearch={vi.fn()}
      />
    );

    const left2 = parseFloat(toolbar.style.left);
    const top2 = parseFloat(toolbar.style.top);
    expect(left2).toBeGreaterThanOrEqual(10);
    expect(top2).toBeGreaterThanOrEqual(10);
  });

  it("matches terminal theme darkness for dark and light terminals regardless of app theme", () => {
    const { container, rerender } = render(
      <TerminalSelectionToolbar
        visible={true}
        x={150}
        y={200}
        selectedText="ls -la"
        isLightTerminal={false}
        onClose={vi.fn()}
        onCopy={vi.fn()}
        onPasteSelection={vi.fn()}
        onSearch={vi.fn()}
      />
    );

    const toolbar = container.querySelector('[role="toolbar"]') as HTMLElement;
    expect(toolbar.className).toContain("bg-[#13141f]/98");
    expect(toolbar.className).toContain("text-slate-100");
    expect(toolbar.className).not.toContain("bg-popover/98");

    rerender(
      <TerminalSelectionToolbar
        visible={true}
        x={150}
        y={200}
        selectedText="ls -la"
        isLightTerminal={true}
        onClose={vi.fn()}
        onCopy={vi.fn()}
        onPasteSelection={vi.fn()}
        onSearch={vi.fn()}
      />
    );

    expect(toolbar.className).toContain("bg-white/98");
    expect(toolbar.className).toContain("text-slate-900");
  });
});

