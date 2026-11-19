import {
  BadRequestException,
  Body,
  CanActivate,
  Controller,
  createParamDecorator,
  ExecutionContext,
  ForbiddenException,
  Get,
  HttpCode,
  Injectable,
  Patch,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsEmail, IsString, Length, Matches } from 'class-validator';
import type { Request, Response } from 'express';
import { AuthService } from './auth.service';

export class LoginDto {
  @IsEmail()
  @Length(3, 254)
  email: string;

  @IsString()
  @Length(1, 128)
  password: string;
}

export class RegisterDto extends LoginDto {
  @Length(9, 128)
  declare password: string;

  @IsString()
  @Length(9, 128)
  passwordConfirmation: string;

  @Transform(({ value }) =>
    typeof value === 'string' ? value.replace(/[ ()-]/g, '') : value,
  )
  @IsString()
  @Matches(/^\+?[0-9]{8,15}$/, {
    message: '전화번호는 숫자 8~15자리로 입력하세요.',
  })
  phoneNumber: string;
}

class PasswordDto {
  @IsString()
  @Length(1, 128)
  currentPassword: string;

  @IsString()
  @Length(9, 128)
  password: string;
}

type AuthRequest = Request & { userId: string };
export const UserId = createParamDecorator(
  (_: unknown, context: ExecutionContext) =>
    context.switchToHttp().getRequest<AuthRequest>().userId,
);

@Injectable()
export class AccessGuard implements CanActivate {
  constructor(private readonly auth: AuthService) {}

  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<AuthRequest>();
    const token = /^Bearer ([^ ]+)$/i.exec(
      request.headers.authorization ?? '',
    )?.[1];
    if (!token) throw new UnauthorizedException();
    request.userId = await this.auth.authenticate(token);
    return true;
  }
}

const cookieOptions = (request: Request) => ({
  httpOnly: true,
  sameSite: 'strict' as const,
  secure:
    process.env.NODE_ENV === 'production' ||
    process.env.COOKIE_SECURE === 'true' ||
    request.headers.origin?.startsWith('https://') === true,
  path: '/api/v1/auth',
});

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('register')
  register(@Body() body: RegisterDto, @Req() request: Request) {
    this.verifyOrigin(request);
    if (body.password !== body.passwordConfirmation) {
      throw new BadRequestException({
        code: 'PASSWORD_MISMATCH',
        message: '비밀번호가 일치하지 않습니다.',
      });
    }
    return this.auth.register(
      body.email,
      body.password,
      body.phoneNumber,
      request.ip ?? request.socket.remoteAddress,
    );
  }

  @Post('login')
  @HttpCode(200)
  async login(
    @Body() body: LoginDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    this.verifyOrigin(request);
    const session = await this.auth.login(
      body.email,
      body.password,
      request.ip ?? request.socket.remoteAddress,
    );
    response.cookie('obsera_refresh', session.token, {
      ...cookieOptions(request),
      maxAge: 30 * 86400000,
    });
    return { accessToken: session.accessToken };
  }

  @Post('refresh')
  @HttpCode(200)
  async refresh(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    this.verifyOrigin(request);
    const session = await this.auth.refresh(this.refreshToken(request));
    response.cookie('obsera_refresh', session.token, {
      ...cookieOptions(request),
      maxAge: 30 * 86400000,
    });
    return { accessToken: session.accessToken };
  }

  @Post('logout')
  @HttpCode(204)
  async logout(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    this.verifyOrigin(request);
    await this.auth.logout(this.refreshToken(request, false));
    response.clearCookie('obsera_refresh', cookieOptions(request));
  }

  @Patch('password')
  @HttpCode(204)
  @UseGuards(AccessGuard)
  async changePassword(
    @UserId() user: string,
    @Body() body: PasswordDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    await this.auth.changePassword(user, body.currentPassword, body.password);
    response.clearCookie('obsera_refresh', cookieOptions(request));
  }

  @Get('me')
  @UseGuards(AccessGuard)
  me(@UserId() userId: string) {
    return this.auth.me(userId);
  }

  private refreshToken(request: Request, required = true) {
    const token = /(?:^|;\s*)obsera_refresh=([A-Za-z0-9_-]{43})(?:;|$)/.exec(
      request.headers.cookie ?? '',
    )?.[1];
    if (!token && required) throw new UnauthorizedException();
    return token ?? '';
  }

  private verifyOrigin(request: Request) {
    const origin = request.headers.origin;
    const fetchSite = request.headers['sec-fetch-site'];
    if (fetchSite === 'cross-site') throw new ForbiddenException();
    if (
      !origin ||
      origin === (process.env.WEB_ORIGIN ?? 'http://localhost:5173')
    )
      return;
    // Browsers set Fetch Metadata before Vite or Codespaces forwards the request.
    if (process.env.NODE_ENV !== 'production' && fetchSite === 'same-origin')
      return;
    throw new ForbiddenException({
      code: 'AUTH_ORIGIN_BLOCKED',
      message: '현재 주소에서는 인증 요청이 허용되지 않습니다.',
    });
  }
}
