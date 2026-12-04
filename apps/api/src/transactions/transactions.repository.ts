import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { Db } from '../wallets/wallets.repository';

// lower-case Vietnamese letters with marks, and the plain letter at the same position (đ -> d)
export const VI_MARKED = 'àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ';
export const VI_PLAIN = 'aaaaaaaaaaaaaaaaaeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyyd';
/** the same folding in JS: lower-case, strip combining marks, đ -> d */
export const foldVietnamese = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').normalize('NFC');

@Injectable()
export class TransactionsRepository {
  constructor(private prisma: PrismaService) {}

  /** Every lookup is scoped by user_id (from the JWT) AND excludes soft-deleted rows. */
  findOwned(userId: string, id: string, db: Db = this.prisma) {
    return db.transaction.findFirst({ where: { id, userId, deletedAt: null } });
  }
  create(data: Prisma.TransactionUncheckedCreateInput, db: Db = this.prisma) {
    return db.transaction.create({ data });
  }
  update(id: string, data: Prisma.TransactionUncheckedUpdateInput, db: Db = this.prisma) {
    return db.transaction.update({ where: { id }, data });
  }
  softDelete(id: string, db: Db = this.prisma) {
    return db.transaction.update({ where: { id }, data: { deletedAt: new Date() } });
  }
  page(where: Prisma.TransactionWhereInput, orderBy: Prisma.TransactionOrderByWithRelationInput[], skip: number, take: number) {
    return this.prisma.$transaction([this.prisma.transaction.findMany({ where, orderBy, skip, take }), this.prisma.transaction.count({ where })]);
  }
  /**
   * BR-24: ids of the user's rows whose note contains `q`, ignoring case AND Vietnamese diacritics ("ca phe" finds "Cà phê").
   * translate() strips the marks in SQL, so no `unaccent` extension (superuser) is needed.
   */
  async idsWithNote(userId: string, q: string): Promise<string[]> {
    const needle = foldVietnamese(q).replace(/[\\%_]/g, (c) => `\\${c}`);
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM transactions
      WHERE user_id = ${userId}::uuid AND deleted_at IS NULL AND note IS NOT NULL
        AND translate(lower(note), ${VI_MARKED}, ${VI_PLAIN}) LIKE ${'%' + needle + '%'}`;
    return rows.map((r) => r.id);
  }

  /** Income/expense rows of one wallet inside a time window (duplicate detection for CSV import). */
  inWindow(userId: string, walletId: string, from: Date, to: Date) {
    return this.prisma.transaction.findMany({
      where: { userId, walletId, deletedAt: null, type: { in: ['INCOME', 'EXPENSE'] }, occurredAt: { gte: from, lt: to } },
      select: { type: true, amount: true, occurredAt: true, note: true },
    });
  }
}
