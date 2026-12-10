import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Patch, Post, Req, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import {
  changePasswordSchema,
  loginSchema,
  updateProfileSchema,
  type ChangePasswordInput,
  type LoginInput,
  type UpdateProfileInput,
} from '@industrix/contracts';
import { APP_CONFIG } from '../../config/config.module.js';
import type { AppConfig } from '../../config/app-config.js';
import { Errors } from '../../common/http/app-exception.js';
import { ReqMeta, type RequestMeta } from '../../common/http/request-context.js';
import { AuthService } from './auth.service.js';
import { CurrentUser } from './decorators/current-user.decorator.js';
import { Public } from './decorators/public.decorator.js';
import { clearRefreshCookie, readRefreshCookie, setRefreshCookie } from './refresh-cookie.js';
import type { AuthenticatedUser } from './authenticated-user.js';

const AUTH_LIMIT = { default: { limit: 10, ttl: 60_000 } };

@ApiTags('Auth')
@Controller({ path: 'auth', version: '1' })
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Public()
  @Throttle(AUTH_LIMIT)
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Sign in. Returns an access token and sets the httpOnly refresh cookie.' })
  async login(@Body({ schema: loginSchema }) body: LoginInput, @ReqMeta() meta: RequestMeta, @Res({ passthrough: true }) res: Response) {
    const { response, refresh } = await this.auth.login(body, meta);
    setRefreshCookie(res, refresh.token, refresh.expiresAt, this.config.auth.cookieSecure);
    return { data: response };
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Rotate the refresh cookie and obtain a new access token' })
  async refresh(@Req() req: Request, @ReqMeta() meta: RequestMeta, @Res({ passthrough: true }) res: Response) {
    this.assertTrustedOrigin(req);
    try {
      const { response, refresh } = await this.auth.refresh(readRefreshCookie(req), meta);
      setRefreshCookie(res, refresh.token, refresh.expiresAt, this.config.auth.cookieSecure);
      return { data: response };
    } catch (err) {
      clearRefreshCookie(res, this.config.auth.cookieSecure);
      throw err;
    }
  }

  @Public()
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Revoke the current session and clear the refresh cookie' })
  async logout(@Req() req: Request, @ReqMeta() meta: RequestMeta, @Res({ passthrough: true }) res: Response): Promise<void> {
    this.assertTrustedOrigin(req);
    await this.auth.logout(readRefreshCookie(req), meta);
    clearRefreshCookie(res, this.config.auth.cookieSecure);
  }

  @ApiBearerAuth()
  @Get('me')
  @ApiOperation({ summary: 'Current user, role and plant scope' })
  me(@CurrentUser() user: AuthenticatedUser) {
    return { data: this.auth.me(user) };
  }

  @ApiBearerAuth()
  @Patch('me')
  @ApiOperation({ summary: 'Update own profile' })
  async updateMe(@CurrentUser() user: AuthenticatedUser, @Body({ schema: updateProfileSchema }) body: UpdateProfileInput, @ReqMeta() meta: RequestMeta) {
    return { data: await this.auth.updateProfile(user, body, meta) };
  }

  @ApiBearerAuth()
  @Throttle(AUTH_LIMIT)
  @Post('change-password')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Change own password; other sessions are signed out' })
  async changePassword(
    @CurrentUser() user: AuthenticatedUser,
    @Body({ schema: changePasswordSchema }) body: ChangePasswordInput,
    @Req() req: Request,
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    await this.auth.changePassword(user, body, readRefreshCookie(req), meta);
  }

  /**
   * Cookie-authenticated endpoints additionally reject cross-site requests by Origin
   * (defence in depth on top of SameSite=Strict).
   */
  private assertTrustedOrigin(req: Request): void {
    const origin = req.headers.origin;
    if (origin && !this.config.http.corsOrigins.includes(origin)) throw Errors.forbidden('Untrusted origin');
  }
}
