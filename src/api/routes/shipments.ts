import { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { requireStaff, requireUser, tenantScope } from '../../auth/hooks';
import { NotVoidableError } from '../../shipments/service';
import { toShipmentDto, toTrackingEventDto } from '../../shipments/dto';
import { Shipment, isShipmentStatus } from '../../types';
import { ApiDeps } from '../app';
import { ApiError } from '../errors';
import { isUuid, parsePagination } from '../pagination';

interface ListQuery {
  status?: string;
  orderId?: string;
  limit?: string;
  offset?: string;
}

interface IdParams {
  id: string;
}

export function shipmentRoutes(deps: ApiDeps): FastifyPluginAsync {
  /** Loads a shipment the caller may see. Other tenants' shipments are a 404, not a 403. */
  async function loadVisible(request: FastifyRequest<{ Params: IdParams }>): Promise<Shipment> {
    const user = request.user!;
    const { id } = request.params;
    const shipment = isUuid(id) ? await deps.shipments.getShipment(id) : null;
    const scope = tenantScope(user);
    if (!shipment || (scope !== null && shipment.customerId !== scope)) {
      throw new ApiError(404, 'shipment_not_found', `shipment ${id} not found`);
    }
    return shipment;
  }

  return async (app) => {
    app.addHook('onRequest', requireUser(deps.jwtSecret));

    app.get<{ Querystring: ListQuery }>('/shipments', async (request) => {
      const user = request.user!;
      const { status, orderId } = request.query;
      if (status !== undefined && status !== '' && !isShipmentStatus(status)) {
        throw new ApiError(400, 'invalid_parameter', `unknown status "${status}"`);
      }
      if (orderId !== undefined && orderId !== '' && !isUuid(orderId)) {
        throw new ApiError(400, 'invalid_parameter', 'orderId must be a UUID');
      }
      const { limit, offset } = parsePagination(request.query);
      const result = await deps.shipments.listShipments({
        customerId: tenantScope(user),
        status: status && isShipmentStatus(status) ? status : undefined,
        orderId: orderId || undefined,
        limit,
        offset,
      });
      return { items: result.items.map(toShipmentDto), total: result.total };
    });

    app.get<{ Params: IdParams }>('/shipments/:id', async (request) => {
      return toShipmentDto(await loadVisible(request));
    });

    app.get<{ Params: IdParams }>('/shipments/:id/label', async (request, reply) => {
      const shipment = await loadVisible(request);
      const label = await deps.shipments.getLabel(shipment.id);
      if (!label) throw new ApiError(404, 'label_not_found', 'no label has been purchased for this shipment yet');
      return reply
        .type('text/plain; charset=utf-8')
        .header('content-disposition', `inline; filename="${shipment.trackingNumber ?? shipment.id}.zpl"`)
        .send(label.content);
    });

    app.get<{ Params: IdParams }>('/shipments/:id/tracking', async (request) => {
      const shipment = await loadVisible(request);
      const events = await deps.shipments.listTrackingEvents(shipment.id);
      return { items: events.map(toTrackingEventDto) };
    });

    app.post<{ Params: IdParams; Body: { reason?: string } | null }>('/shipments/:id/void', async (request) => {
      const user = requireStaff(request);
      const shipment = await loadVisible(request);
      const reason = typeof request.body?.reason === 'string' && request.body.reason.trim() ? request.body.reason.trim() : 'voided_by_staff';
      try {
        const voided = await deps.voidShipment(shipment.id, reason);
        if (!voided) throw new ApiError(404, 'shipment_not_found', `shipment ${shipment.id} not found`);
        request.log.info({ shipmentId: shipment.id, userId: user.userId, reason }, 'shipment voided by staff');
        return toShipmentDto(voided);
      } catch (err) {
        if (err instanceof NotVoidableError) {
          throw new ApiError(409, 'not_voidable', `shipment is ${err.status} and can no longer be voided`);
        }
        throw err;
      }
    });
  };
}
