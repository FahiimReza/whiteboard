import { create } from "zustand";
import { api, type Board } from "@/lib/api";

type State = {
  boards: Board[];
  trash: Board[];
  activeId: number | null;
  loading: boolean;
  load: () => Promise<void>;
  create: (name: string) => Promise<Board>;
  rename: (id: number, name: string) => Promise<void>;
  /** Soft-delete to trash (#16). */
  remove: (id: number) => Promise<void>;
  loadTrash: () => Promise<void>;
  restore: (id: number) => Promise<void>;
  permanentDelete: (id: number) => Promise<void>;
  setTags: (id: number, tags: string[]) => Promise<string[]>;
  setActive: (id: number) => void;
};

export const useBoardStore = create<State>((set, get) => ({
  boards: [],
  trash: [],
  activeId: null,
  loading: false,
  load: async () => {
    set({ loading: true });
    try {
      const boards = await api.listBoards();
      const current = get().activeId;
      const activeId = boards.some((b) => b.id === current) ? current : (boards[0]?.id ?? null);
      set({ boards, activeId });
    } finally {
      set({ loading: false });
    }
  },
  create: async (name) => {
    const b = await api.createBoard(name);
    set({ boards: [...get().boards, b], activeId: b.id });
    return b;
  },
  rename: async (id, name) => {
    await api.renameBoard(id, name);
    set({ boards: get().boards.map((b) => (b.id === id ? { ...b, name } : b)) });
  },
  remove: async (id) => {
    await api.trashBoard(id);
    const boards = get().boards.filter((b) => b.id !== id);
    set({
      boards,
      activeId: get().activeId === id ? (boards[0]?.id ?? null) : get().activeId,
    });
    await get().loadTrash();
  },
  loadTrash: async () => {
    try {
      set({ trash: await api.listTrash() });
    } catch {
      set({ trash: [] });
    }
  },
  restore: async (id) => {
    await api.restoreBoard(id);
    await get().loadTrash();
    await get().load();
  },
  permanentDelete: async (id) => {
    await api.deleteBoard(id);
    set({ trash: get().trash.filter((b) => b.id !== id) });
  },
  setTags: async (id, tags) => {
    const applied = await api.setBoardTags(id, tags);
    set({ boards: get().boards.map((b) => (b.id === id ? { ...b, tags: applied } : b)) });
    return applied;
  },
  setActive: (id) => set({ activeId: id }),
}));
