import {
  ConflictException,
  HttpException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  createHash,
  randomBytes,
  randomUUID,
  scrypt as derive,
  timingSafeEqual,
} from 'node:crypto';
import { promisify } from 'node:util';
import { DataSource, EntityManager, QueryFailedError } from 'typeorm';

const scrypt = promisify(derive);
const hashToken = (token: string) =>
  createHash('sha256').update(token).digest();
const refreshLifetime = 30 * 24 * 60 * 60 * 1000;

async function passwordHash(
  password: string,
  salt = randomBytes(16).toString('hex'),
) {
  const hash = (await scrypt(password, salt, 64)) as Buffer;
  return `${salt}:${hash.toString('hex')}`;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly db: DataSource,
    private readonly jwt: JwtService,
  ) {}

  async register(
    email: string,
    password: string,
    phoneNumber: string,
    ip: string,
  ) {
    await this.limitAttempt('register', ip, 10);
    email = email.trim().toLowerCase();
    const passwordDigest = await passwordHash(password);
    try {
      return await this.db.transaction(async (tx) => {
        const user = await tx.query(
          'INSERT INTO users (email,password_hash,phone_number) VALUES (?,?,?)',
          [email, passwordDigest, phoneNumber],
        );
        const organization = await tx.query(
          "INSERT INTO organizations (name,plan) VALUES ('Personal','FREE')",
        );
        await tx.query(
          "INSERT INTO organization_members VALUES (?,?,'OWNER')",
          [organization.insertId, user.insertId],
        );
        await tx.query(
          "INSERT INTO projects (organization_id,name) VALUES (?,'Default')",
          [organization.insertId],
        );
        await tx.query(
          "INSERT INTO audit_logs (organization_id,user_id,action,details) VALUES (?,?,'ACCOUNT_CREATED',JSON_OBJECT())",
          [organization.insertId, user.insertId],
        );
        return { id: String(user.insertId), email };
      });
    } catch (error) {
      if (
        (error instanceof QueryFailedError &&
          (error.driverError as NodeJS.ErrnoException).code) === 'ER_DUP_ENTRY'
      ) {
        throw new ConflictException({
          code: 'EMAIL_EXISTS',
          message: '이미 등록된 이메일입니다.',
        });
      }
      throw error;
    }
  }

  async login(email: string, password: string, ip: string) {
    email = email.trim().toLowerCase();
    await this.limitAttempt('login', ip, 20);
    const [user] = await this.db.query(
      'SELECT id,password_hash FROM users WHERE email=?',
      [email],
    );
    const expected =
      user?.password_hash ??
      `00000000000000000000000000000000:${'0'.repeat(128)}`;
    const actual = await passwordHash(password, expected.split(':')[0]);
    if (!timingSafeEqual(Buffer.from(expected), Buffer.from(actual)) || !user)
      throw new UnauthorizedException();
    return this.db.transaction(async (tx) => {
      const [locked] = await tx.query(
        'SELECT password_hash FROM users WHERE id=? FOR UPDATE',
        [user.id],
      );
      if (locked?.password_hash !== expected) throw new UnauthorizedException();
      return this.issue(
        tx,
        user.id,
        randomUUID(),
        new Date(Date.now() + refreshLifetime),
      );
    });
  }

  private async limitAttempt(scope: string, ip: string, limit: number) {
    const time = Math.floor(Date.now() / 600000);
    const key = createHash('sha256').update(`${scope}:${ip}`).digest();
    await this.db.transaction(async (tx) => {
      await tx.query(
        'INSERT INTO login_limits (client_key,bucket,attempts) VALUES (?,?,1) ON DUPLICATE KEY UPDATE attempts=attempts+1',
        [key, time],
      );
      const [row] = await tx.query(
        'SELECT attempts FROM login_limits WHERE client_key=? AND bucket=?',
        [key, time],
      );
      if (row.attempts > limit)
        throw new HttpException('Too many attempts', 429);
    });
  }

  private async issue(
    tx: EntityManager,
    userId: string,
    family: string,
    expires: Date,
  ) {
    const token = randomBytes(32).toString('base64url');
    await tx.query(
      'INSERT INTO refresh_sessions (user_id,family,token_hash,expires_at) VALUES (?,?,?,?)',
      [userId, family, hashToken(token), expires],
    );
    return {
      accessToken: await this.jwt.signAsync({
        sub: String(userId),
        sid: family,
      }),
      token,
    };
  }

  async refresh(token: string) {
    const result = await this.db.transaction(async (tx) => {
      const session = await this.lockSession(tx, token);
      if (!session || session.revoked_at || session.expires_at <= new Date())
        return;
      if (session.used_at) {
        await tx.query(
          'UPDATE refresh_sessions SET revoked_at=UTC_TIMESTAMP(3) WHERE family=?',
          [session.family],
        );
        return;
      }
      await tx.query(
        'UPDATE refresh_sessions SET used_at=UTC_TIMESTAMP(3) WHERE id=?',
        [session.id],
      );
      return this.issue(
        tx,
        session.user_id,
        session.family,
        session.expires_at,
      );
    });
    if (!result) throw new UnauthorizedException();
    return result;
  }

  async logout(token: string) {
    await this.db.transaction(async (tx) => {
      const session = await this.lockSession(tx, token);
      if (session)
        await tx.query(
          'UPDATE refresh_sessions SET revoked_at=UTC_TIMESTAMP(3) WHERE family=?',
          [session.family],
        );
    });
  }

  private async lockSession(tx: EntityManager, token: string) {
    const hash = hashToken(token);
    const [owner] = await tx.query(
      'SELECT user_id FROM refresh_sessions WHERE token_hash=?',
      [hash],
    );
    if (!owner) return;
    await tx.query('SELECT id FROM users WHERE id=? FOR UPDATE', [
      owner.user_id,
    ]);
    const [session] = await tx.query(
      'SELECT * FROM refresh_sessions WHERE token_hash=? FOR UPDATE',
      [hash],
    );
    return session;
  }

  async changePassword(userId: string, current: string, password: string) {
    const [user] = await this.db.query(
      'SELECT password_hash FROM users WHERE id=?',
      [userId],
    );
    const expected = user?.password_hash as string | undefined;
    if (!expected) throw new UnauthorizedException();
    const actual = await passwordHash(current, expected.split(':')[0]);
    if (!timingSafeEqual(Buffer.from(expected), Buffer.from(actual)))
      throw new UnauthorizedException('현재 비밀번호가 일치하지 않습니다.');
    const next = await passwordHash(password);
    await this.db.transaction(async (tx) => {
      const { affectedRows } = await tx.query(
        'UPDATE users SET password_hash=? WHERE id=? AND password_hash=?',
        [next, userId, expected],
      );
      if (affectedRows !== 1)
        throw new ConflictException('비밀번호가 이미 변경되었습니다.');
      await tx.query(
        'UPDATE refresh_sessions SET revoked_at=UTC_TIMESTAMP(3) WHERE user_id=? AND revoked_at IS NULL',
        [userId],
      );
    });
  }

  async authenticate(token: string) {
    let claims: { sub: string; sid: string };
    try {
      claims = await this.jwt.verifyAsync(token);
    } catch {
      throw new UnauthorizedException();
    }
    const [active] = await this.db.query(
      'SELECT user_id FROM refresh_sessions WHERE family=? AND user_id=? AND revoked_at IS NULL AND used_at IS NULL AND expires_at>UTC_TIMESTAMP(3) LIMIT 1',
      [claims.sid, claims.sub],
    );
    if (!active) throw new UnauthorizedException();
    return claims.sub;
  }

  async me(userId: string) {
    const [user] = await this.db.query(
      'SELECT id,email,created_at,phone_number,is_verified FROM users WHERE id=?',
      [userId],
    );
    return { ...user, is_verified: Boolean(user.is_verified) };
  }
}
