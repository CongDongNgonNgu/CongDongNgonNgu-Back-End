import { Body, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { MembershipFulfillmentService } from './membership.fulfillment.service';
import type { UserRecord } from '../identity/identity.types';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiResponse, ApiTags } from '@nestjs/swagger';
import { IsIn, IsString, IsUUID, Matches } from 'class-validator';
import { MembershipPaymentService } from './membership.payment.service';
import { CurrentUser, Roles } from '../auth/auth.decorators';
import { AccessTokenGuard } from '../auth/guards/access-token.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { success } from '../common/http/api-response';
import { MembershipFinanceService, type FinanceGranularity, type MembershipFinanceQuery } from './membership.finance';

export class MembershipFinanceQueryDto implements MembershipFinanceQuery {
  @ApiProperty({ type: String, format: 'date', description: 'Inclusive local date' })
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/u)
  from!: string;

  @ApiProperty({ type: String, format: 'date', description: 'Exclusive local date' })
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/u)
  to!: string;

  @ApiProperty({ enum: ['day', 'month', 'year'] })
  @IsIn(['day', 'month', 'year'])
  granularity!: FinanceGranularity;
}

export class MembershipFinanceInspectionQueryDto {
  @ApiProperty({ type: String, format: 'uuid' })
  @IsUUID('4')
  userId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  @IsUUID('4')
  attemptId!: string;
}

@ApiTags('Administration')
@ApiBearerAuth('bearer')
@Controller('admin/finance/membership')
@UseGuards(AccessTokenGuard, RolesGuard)
@Roles('ADMIN')
export class MembershipFinanceController {
  constructor(
    private readonly finance: MembershipFinanceService,
    private readonly payments: MembershipPaymentService,
    private readonly fulfillment: MembershipFulfillmentService,
  ) {}

  @ApiOperation({ summary: 'Read-only comparison of a membership attempt with PayOS (ADMIN only)' })
  @ApiResponse({ status: 200, description: 'Successful response', schema: { $ref: '#/components/schemas/ApiSuccess' } })
  @ApiResponse({ status: 403, description: 'Admin role required', schema: { $ref: '#/components/schemas/ApiError' } })
  @Get('inspect')
  async inspect(@Query() query: MembershipFinanceInspectionQueryDto) {
    return success(await this.payments.inspectPaymentAttempt(query.userId, query.attemptId), 'Membership payment inspection');
  }

  @ApiOperation({ summary: 'Recover exact verified PayOS settlement (ADMIN only)' })
  @ApiResponse({ status: 201, description: 'Recovery result', schema: { $ref: '#/components/schemas/ApiSuccess' } })
  @ApiResponse({ status: 409, description: 'Manual review required', schema: { $ref: '#/components/schemas/ApiError' } })
  @Post('recover')
  async recover(@Body() input: MembershipFinanceInspectionQueryDto, @CurrentUser() admin: UserRecord) {
    const evidence = await this.payments.prepareRecoveryEvidence(input.userId, input.attemptId, admin.id);
    return success(await this.fulfillment.processVerifiedEvidence(evidence), 'Membership payment recovery');
  }

  @ApiOperation({ summary: 'Release confirmed terminal unpaid PayOS link (ADMIN only)' })
  @ApiResponse({ status: 201, description: 'Release result', schema: { $ref: '#/components/schemas/ApiSuccess' } })
  @ApiResponse({ status: 409, description: 'Manual review required', schema: { $ref: '#/components/schemas/ApiError' } })
  @Post('release')
  async release(@Body() input: MembershipFinanceInspectionQueryDto, @CurrentUser() admin: UserRecord) {
    return success(await this.payments.releaseUnpaidPaymentAttempt(input.userId, input.attemptId, admin.id), 'Membership payment release');
  }

  @ApiOperation({ summary: 'Membership settlement summary (ADMIN only)' })
  @ApiResponse({ status: 200, description: 'Successful response', schema: { $ref: '#/components/schemas/ApiSuccess' } })
  @ApiResponse({ status: 400, description: 'Invalid report range', schema: { $ref: '#/components/schemas/ApiError' } })
  @ApiResponse({ status: 401, description: 'Authentication required', schema: { $ref: '#/components/schemas/ApiError' } })
  @ApiResponse({ status: 403, description: 'Admin role required', schema: { $ref: '#/components/schemas/ApiError' } })
  @Get('summary')
  async summary(@Query() query: MembershipFinanceQueryDto) {
    return success(await this.finance.summary(query), 'Membership settlement summary');
  }
}
