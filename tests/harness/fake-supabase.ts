/**
 * Supabase falso en memoria para tests de componentes.
 *
 * Imita el subconjunto del cliente que usan los componentes (auth.getUser,
 * from().select/insert/update + filtros, rpc, storage.from().upload) y registra cada
 * llamada para poder afirmar sobre lo que el componente envió. No habla con la
 * red. Las consultas select filtran las filas del fixture por los `eq`
 * aplicados, suficiente para los listados de la app.
 */
import { vi } from "vitest";

export interface RecordedCall {
  table: string;
  op: "select" | "insert" | "update" | "delete";
  payload?: unknown;
  filters: [string, unknown][];
}

export interface UploadCall {
  bucket: string;
  path: string;
  file: unknown;
  options?: unknown;
}

export interface FakeSupabaseOptions {
  user?: { id: string } | null;
  tables?: Record<string, Record<string, unknown>[]>;
  /** Error a devolver en el próximo insert sobre esa tabla. */
  insertErrors?: Record<string, { message: string }>;
  updateErrors?: Record<string, { message: string }>;
  /** Error a devolver en el próximo select sobre esa tabla (lectura fallida). */
  selectErrors?: Record<string, { message: string }>;
  uploadError?: { message: string } | null;
  /** Error a devolver en createSignedUrl. */
  signedUrlError?: { message: string } | null;
  /** Resultado de supabase.rpc(nombre) por función. Por defecto { data: true, error: null }. */
  rpcResults?: Record<string, { data: unknown; error: { message: string; code?: string } | null }>;
  /** Funciones cuya llamada lanza una excepción de red (Promise rechazada). */
  rpcThrows?: string[];
  /**
   * Retiene la lectura de una tabla a partir de la llamada N (0 = la primera),
   * para probar estados intermedios (p. ej. refresco pendiente tras una RPC).
   */
  selectGate?: { table: string; after: number; promise: Promise<void> };
  /** Retiene la llamada a una RPC hasta que se libere (respuesta tardía). */
  rpcGate?: { fn: string; promise: Promise<void> };
  /** Varias llamadas a la misma RPC, cada una retenida por su puerta (en orden). */
  rpcGateQueue?: { fn: string; promises: Promise<void>[] };
  /** Retiene auth.getUser() hasta que se libere (sesión diferida). */
  authGate?: Promise<void>;
}

export interface RpcCall {
  fn: string;
  args: unknown;
}

type Result = { data: unknown; error: { message: string } | null };

class QueryBuilder implements PromiseLike<Result> {
  private op: RecordedCall["op"] = "select";
  private payload: unknown;
  private filters: [string, unknown][] = [];
  private wantSingle = false;
  private wantRows = false;

  constructor(private readonly table: string, private readonly fake: FakeSupabase) {}

  select() {
    if (this.op === "select" || this.op === "update") this.wantRows = true;
    return this;
  }
  insert(payload: unknown) { this.op = "insert"; this.payload = payload; return this; }
  update(payload: unknown) { this.op = "update"; this.payload = payload; return this; }
  delete() { this.op = "delete"; return this; }
  eq(col: string, val: unknown) { this.filters.push([col, val]); return this; }
  /** `in(col, valores)`: se registra como filtro `[col, { in: valores }]`. */
  in(col: string, vals: unknown[]) { this.filters.push([col, { in: vals }]); return this; }
  order() { return this; }
  limit() { return this; }
  maybeSingle() { this.wantSingle = true; return this; }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  single(): any { this.wantSingle = true; return this; }

  private execute(): Result {
    this.fake.calls.push({ table: this.table, op: this.op, payload: this.payload, filters: this.filters });
    if (this.op === "insert") {
      const err = this.fake.options.insertErrors?.[this.table] ?? null;
      if (err) return { data: null, error: err };
      const rows = Array.isArray(this.payload) ? this.payload : [this.payload];
      const withIds = rows.map((r, i) => ({ id: `${this.table}-new-${this.fake.calls.length}-${i}`, ...(r as object) }));
      return { data: this.wantSingle ? withIds[0] : withIds, error: null };
    }
    const selectError = this.op === "select" ? this.fake.options.selectErrors?.[this.table] ?? null : null;
    if (selectError) return { data: null, error: selectError };
    const rows = (this.fake.options.tables?.[this.table] ?? []).filter((row) =>
      this.filters.every(([col, val]) =>
        val && typeof val === "object" && "in" in (val as object)
          ? ((val as { in: unknown[] }).in).includes(row[col])
          : row[col] === val,
      ),
    );
    if (this.op === "update" || this.op === "delete") {
      const err = this.fake.options.updateErrors?.[this.table] ?? null;
      if (err) return { data: null, error: err };
      // update().select(): como PostgREST, devuelve las filas afectadas (sin
      // mutar el fixture). Sin select() devuelve data null.
      if (this.op === "update" && this.wantRows) {
        return { data: rows.map((r) => ({ ...r, ...(this.payload as object) })), error: null };
      }
      return { data: null, error: null };
    }
    if (this.wantSingle) return { data: rows[0] ?? null, error: null };
    return { data: rows, error: null };
  }

  then<R1 = Result, R2 = never>(
    onfulfilled?: ((value: Result) => R1 | PromiseLike<R1>) | null,
    onrejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
  ): PromiseLike<R1 | R2> {
    const gate = this.fake.options.selectGate;
    const alreadyRead = this.fake.calls.filter((c) => c.table === this.table).length;
    const pending = gate && gate.table === this.table && alreadyRead >= gate.after
      ? gate.promise.then(() => this.execute())
      : Promise.resolve(this.execute());
    return pending.then(onfulfilled, onrejected);
  }
}

export interface SignedUrlCall {
  bucket: string;
  path: string;
  expiresIn: number;
}

export class FakeSupabase {
  calls: RecordedCall[] = [];
  uploads: UploadCall[] = [];
  signedUrls: SignedUrlCall[] = [];
  removed: { bucket: string; paths: string[] }[] = [];

  constructor(public options: FakeSupabaseOptions = {}) {}

  auth = {
    getUser: vi.fn(async () => {
      if (this.options.authGate) await this.options.authGate;
      return {
        data: { user: this.options.user === undefined ? { id: "user-1" } : this.options.user },
        error: null,
      };
    }),
  };

  from(table: string) {
    return new QueryBuilder(table, this);
  }

  rpcCalls: RpcCall[] = [];

  async rpc(fn: string, args?: unknown) {
    this.rpcCalls.push({ fn, args });
    const queue = this.options.rpcGateQueue;
    const nextGate = queue && queue.fn === fn ? queue.promises.shift() : undefined;
    if (nextGate) {
      await nextGate;
    } else if (this.options.rpcGate && this.options.rpcGate.fn === fn) {
      await this.options.rpcGate.promise;
    }
    if (this.options.rpcThrows?.includes(fn)) throw new Error("Failed to fetch");
    return this.options.rpcResults?.[fn] ?? { data: true, error: null };
  }

  storage = {
    from: (bucket: string) => ({
      upload: async (path: string, file: unknown, options?: unknown) => {
        this.uploads.push({ bucket, path, file, options });
        const error = this.options.uploadError ?? null;
        return { data: error ? null : { path }, error };
      },
      remove: async (paths: string[]) => {
        this.removed.push({ bucket, paths });
        return { data: [], error: null };
      },
      createSignedUrl: async (path: string, expiresIn: number) => {
        this.signedUrls.push({ bucket, path, expiresIn });
        const error = this.options.signedUrlError ?? null;
        return {
          data: error ? null : { signedUrl: `https://storage.test/${bucket}/${path}?token=t&expires=${expiresIn}` },
          error,
        };
      },
    }),
  };

  callsTo(table: string, op?: RecordedCall["op"]) {
    return this.calls.filter((c) => c.table === table && (!op || c.op === op));
  }
}
