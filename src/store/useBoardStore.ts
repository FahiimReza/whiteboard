import { create } from "zustand";
import { api, type Board } from "@/lib/api";

type State = {
  boards: Board[];
  activeId: number | null;
  loading: boolean;
  load: () => Promise<void>;
  create: (name: string) => Promise<void>;
  rename: (id: number, name: string) => Promise<void>;
  remove: (id: number) => Promise<void>;
  setActive: (id: number) => void;
};

export const useBoardStore = create<State>((set, get) => ({
  boards: [],
  activeId: null,
  loading: false,
  load: async () => {
    set({ loading: true });
    try {
      const boards = await api.listBoards();
      set({ boards, activeId: boards[0]?.id ?? null });
    } finally {
      set({ loading: false });
    }
  },
  create: async (name) => {
    const b = await api.createBoard(name);
    set({ boards: [...get().boards, b], activeId: b.id });
  },
  rename: async (id, name) => {
    await api.renameBoard(id, name);
    set({ boards: get().boards.map((b) => (b.id === id ? { ...b, name } : b)) });
  },
  remove: async (id) => {
    await api.deleteBoard(id);
    const boards = get().boards.filter((b) => b.id !== id);
    set({ boards, activeId: boards[0]?.id ?? null });
  },
  setActive: (id) => set({ activeId: id }),
}));
