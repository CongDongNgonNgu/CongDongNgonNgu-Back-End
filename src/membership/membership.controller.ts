import { ApiBearerAuth, ApiBody, ApiHeader, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AccessTokenGuard, type AuthenticatedRequest } from '../auth/guards/access-token.guard';
import { success } from '../common/http/api-response';
import { MembershipContributionCreditService } from './membership.contribution-credit';
import { RedeemMembershipCreditDto } from './membership.fulfillment.dto';
import { MembershipFulfillmentService } from './membership.fulfillment.service';
import { CreateMembershipOrderDto, MembershipOrderHistoryQueryDto } from './membership.payment.dto';
import { MembershipPaymentService } from './membership.payment.service';
import { MembershipPolicyService } from './membership.policy';
import { MembershipAuthorizationService } from './membership.service';

@ApiTags("Membership")
@ApiResponse({ status: 400, description: 'Request validation failed', schema: { $ref: '#/components/schemas/ApiError' } })
@Controller('membership')
export class MembershipController {
  constructor(
    private readonly memberships: MembershipAuthorizationService,
    private readonly policy: MembershipPolicyService,
    private readonly contributionCredits: MembershipContributionCreditService,
    private readonly payments: MembershipPaymentService,
    private readonly fulfillment: MembershipFulfillmentService,
  ) {}

  @ApiOperation({ summary: "Catalog - Membership" })
  @ApiResponse({ status: 200, description: 'Successful response', schema: { $ref: '#/components/schemas/ApiSuccess' } })
  @Get('catalog')
  async catalog() {
    return success(
      await this.payments.getCatalog(),
      'Membership catalog',
    );
  }

  @ApiOperation({ summary: "Capabilities - Membership" })
  @ApiBearerAuth('bearer')
  @ApiResponse({ status: 401, description: 'Valid application access token required', schema: { $ref: '#/components/schemas/ApiError' } })
  @ApiResponse({ status: 200, description: 'Successful response', schema: { $ref: '#/components/schemas/ApiSuccess' } })
  @Get('capabilities')
  @UseGuards(AccessTokenGuard)
  async capabilities(@Req() request: AuthenticatedRequest) {
    return success(
      await this.memberships.getCapabilityProjection(request.user!.user.id),
      'Membership capabilities',
    );
  }

  @ApiOperation({ summary: "Policy Projection - Membership" })
  @ApiBearerAuth('bearer')
  @ApiResponse({ status: 401, description: 'Valid application access token required', schema: { $ref: '#/components/schemas/ApiError' } })
  @ApiResponse({ status: 200, description: 'Successful response', schema: { $ref: '#/components/schemas/ApiSuccess' } })
  @Get('policy')
  @UseGuards(AccessTokenGuard)
  async policyProjection(@Req() request: AuthenticatedRequest) {
    return success(
      await this.policy.getPolicyProjection(request.user!.user.id),
      'Membership policy',
    );
  }

  @ApiOperation({ summary: "Contribution Credit - Membership" })
  @ApiBearerAuth('bearer')
  @ApiResponse({ status: 401, description: 'Valid application access token required', schema: { $ref: '#/components/schemas/ApiError' } })
  @ApiResponse({ status: 200, description: 'Successful response', schema: { $ref: '#/components/schemas/ApiSuccess' } })
  @Get('contribution-credit')
  @UseGuards(AccessTokenGuard)
  async contributionCredit(@Req() request: AuthenticatedRequest) {
    return success(
      await this.contributionCredits.getProjection(request.user!.user.id),
      'Contribution membership credit',
    );
  }

  @ApiOperation({ summary: "Redeem Contribution Credit - Membership" })
  @ApiBearerAuth('bearer')
  @ApiResponse({ status: 401, description: 'Valid application access token required', schema: { $ref: '#/components/schemas/ApiError' } })
  @ApiHeader({ name: "idempotency-key", required: false, schema: { type: 'string' } })
  @ApiResponse({ status: 201, description: 'Successful response', schema: { $ref: '#/components/schemas/ApiSuccess' } })
  @Post('contribution-credit/redemptions')
  @UseGuards(AccessTokenGuard)
  async redeemContributionCredit(
    @Req() request: AuthenticatedRequest,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() input: RedeemMembershipCreditDto,
  ) {
    return success(
      await this.fulfillment.redeemContributionCredit(request.user!.user.id, idempotencyKey, input),
      'Membership contribution credit redemption',
    );
  }

  @ApiOperation({ summary: "Pay Os Webhook - Membership" })
  @ApiResponse({ status: 201, description: 'Successful response', schema: { $ref: '#/components/schemas/ApiSuccess' } })
  @ApiBody({ required: true, description: 'Provider webhook payload; signature, order and capability validation remain enforced by the payment integration', schema: { type: 'object', additionalProperties: true } })
  @Post('webhooks/payos')
  async payOsWebhook(@Body() payload: unknown) {
    return success(
      await this.fulfillment.handlePayOsWebhook(payload),
      'Membership payment webhook',
    );
  }

  @ApiOperation({ summary: "Create Order - Membership" })
  @ApiBearerAuth('bearer')
  @ApiResponse({ status: 401, description: 'Valid application access token required', schema: { $ref: '#/components/schemas/ApiError' } })
  @ApiHeader({ name: "idempotency-key", required: false, schema: { type: 'string' } })
  @ApiResponse({ status: 201, description: 'Successful response', schema: { $ref: '#/components/schemas/ApiSuccess' } })
  @Post('orders')
  @UseGuards(AccessTokenGuard)
  async createOrder(
    @Req() request: AuthenticatedRequest,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() input: CreateMembershipOrderDto,
  ) {
    return success(
      await this.payments.createOrder(request.user!.user.id, idempotencyKey, input),
      'Membership payment order',
    );
  }

  @ApiOperation({ summary: 'List owned membership orders' })
  @ApiBearerAuth('bearer')
  @ApiResponse({ status: 401, description: 'Valid application access token required', schema: { $ref: '#/components/schemas/ApiError' } })
  @ApiResponse({ status: 200, description: 'Successful response', schema: { $ref: '#/components/schemas/ApiSuccess' } })
  @Get('orders')
  @UseGuards(AccessTokenGuard)
  async listOrders(@Req() request: AuthenticatedRequest, @Query() query: MembershipOrderHistoryQueryDto) {
    return success(await this.payments.listOrders(request.user!.user.id, query.limit, query.offset), 'Membership order history');
  }

  @ApiOperation({ summary: "Get Order - Membership" })
  @ApiBearerAuth('bearer')
  @ApiResponse({ status: 401, description: 'Valid application access token required', schema: { $ref: '#/components/schemas/ApiError' } })
  @ApiParam({ name: "orderId", required: true, schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({ status: 200, description: 'Successful response', schema: { $ref: '#/components/schemas/ApiSuccess' } })
  @Get('orders/:orderId')
  @UseGuards(AccessTokenGuard)
  async getOrder(
    @Req() request: AuthenticatedRequest,
    @Param('orderId', new ParseUUIDPipe({ version: '4' })) orderId: string,
  ) {
    return success(
      await this.payments.getOrder(request.user!.user.id, orderId),
      'Membership payment order',
    );
  }

  @ApiOperation({ summary: "Create Payment Attempt - Membership" })
  @ApiBearerAuth('bearer')
  @ApiResponse({ status: 401, description: 'Valid application access token required', schema: { $ref: '#/components/schemas/ApiError' } })
  @ApiParam({ name: "orderId", required: true, schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: "idempotency-key", required: false, schema: { type: 'string' } })
  @ApiResponse({ status: 201, description: 'Successful response', schema: { $ref: '#/components/schemas/ApiSuccess' } })
  @Post('orders/:orderId/payment-attempts')
  @UseGuards(AccessTokenGuard)
  async createPaymentAttempt(
    @Req() request: AuthenticatedRequest,
    @Param('orderId', new ParseUUIDPipe({ version: '4' })) orderId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
  ) {
    return success(
      await this.payments.createPaymentAttempt(request.user!.user.id, orderId, idempotencyKey),
      'Membership payment attempt',
    );
  }

  @ApiOperation({ summary: "Get Payment Attempt - Membership" })
  @ApiBearerAuth('bearer')
  @ApiResponse({ status: 401, description: 'Valid application access token required', schema: { $ref: '#/components/schemas/ApiError' } })
  @ApiParam({ name: "attemptId", required: true, schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({ status: 200, description: 'Successful response', schema: { $ref: '#/components/schemas/ApiSuccess' } })
  @Get('payment-attempts/:attemptId')
  @UseGuards(AccessTokenGuard)
  async getPaymentAttempt(
    @Req() request: AuthenticatedRequest,
    @Param('attemptId', new ParseUUIDPipe({ version: '4' })) attemptId: string,
  ) {
    return success(
      await this.payments.getAttempt(request.user!.user.id, attemptId),
      'Membership payment attempt',
    );
  }
}
