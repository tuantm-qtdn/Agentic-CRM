/** Chuẩn bị giá trị cho cột jsonb: luôn stringify (node-postgres biến mảng JS thành mảng Postgres, sai với jsonb). */
export const json = (v: unknown): never => (v === null || v === undefined ? null : JSON.stringify(v)) as never;
