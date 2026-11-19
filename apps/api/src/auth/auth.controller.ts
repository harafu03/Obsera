import {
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
import { IsEmail, IsString, Length } from 'class-validator';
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
  @Length(12, 128)
  declare password: string;
}

class PasswordDto {
  @IsString()
  @Length(1, 128)
  currentPassword: string;

  @IsString()
  @Length(12, 128)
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

const cookieOptions = () => ({
  httpOnly: true,
  sameSite: 'strict' as const,
  secure:
    process.env.NODE_ENV === 'production' ||
    process.env.COOKIE_SECURE === 'true',
  path: '/api/v1/auth',
});

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('register')
  register(@Body() body: RegisterDto, @Req() request: Request) {
    return this.auth.register(
      body.email,
      body.password,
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
      ...cookieOptions(),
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
      ...cookieOptions(),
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
    response.clearCookie('obsera_refresh', cookieOptions());
  }

  @Patch('password')
  @HttpCode(204)
  @UseGuards(AccessGuard)
  async changePassword(
    @UserId() user: string,
    @Body() body: PasswordDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    await this.auth.changePassword(user, body.currentPassword, body.password);
    response.clearCookie('obsera_refresh', cookieOptions());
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
    if (
      origin &&
      origin !== (process.env.WEB_ORIGIN ?? 'http://localhost:5173')
    )
      throw new ForbiddenException();
    if (request.headers['sec-fetch-site'] === 'cross-site')
      throw new ForbiddenException();
  }
}
