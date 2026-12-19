import { Body, Controller, Get, Headers, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiProperty, ApiPropertyOptional, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, Min } from 'class-validator';
import { CurrentUser, Roles } from '../auth/auth.decorators';
import { AccessTokenGuard } from '../auth/guards/access-token.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { success } from '../common/http/api-response';
import type { UserRecord } from '../identity/identity.types';
import { MembershipAdminPriceService, type MembershipPriceMonths, type PublishPriceInput } from './membership.admin-price';

export class PublishMembershipPriceDto implements PublishPriceInput {
  @ApiProperty({ type: String, format: 'uuid' })
  @IsUUID('4')
  planVersionId!: string;

  @ApiProperty({ enum: [1, 3, 6, 12] })
  @IsInt()
  @IsIn([1, 3, 6, 12])
  months!: MembershipPriceMonths;

  @ApiProperty({ type: String, description: 'Explicit approved VND amount, no default' })
  @IsString()
  @Matches(/^[1-9]\d{0,15}$/u)
  amountMinor!: string;
}
export class MembershipPriceListQueryDto {
  @ApiProperty({ type: String, format: 'uuid' })
  @IsUUID('4')
  planVersionId!: string;

  @ApiPropertyOptional({ type: Number, minimum: 1, maximum: 50, default: 20 })
  @Type(() => Number)
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;

  @ApiPropertyOptional({ type: Number, minimum: 0, maximum: 10000, default: 0 })
  @Type(() => Number)
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10000)
  offset?: number;
}

@ApiTags('Administration')
@ApiBearerAuth('bearer')
@Controller('admin/finance/membership/prices')
@UseGuards(AccessTokenGuard, RolesGuard)
@Roles('ADMIN')
export class MembershipAdminPriceController {
  constructor(private readonly prices: MembershipAdminPriceService) {}

  @ApiOperation({ summary: 'List current and historical membership prices (ADMIN only)' })
  @ApiResponse({ status: 200, schema: { $ref: '#/components/schemas/ApiSuccess' } })
  @Get()
  async list(@Query() query: MembershipPriceListQueryDto) {
    return success(await this.prices.list(query.planVersionId, query.limit, query.offset), 'Membership prices');
  }

  @ApiOperation({ summary: 'Publish explicitly approved membership price (ADMIN only)' })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: { type: 'string' } })
  @ApiResponse({ status: 201, schema: { $ref: '#/components/schemas/ApiSuccess' } })
  @Post()
  async publish(@CurrentUser() admin: UserRecord, @Headers('idempotency-key') key: string | undefined, @Body() input: PublishMembershipPriceDto) {
    return success(await this.prices.publish(admin.id, key, input), 'Membership price published');
  }
}
