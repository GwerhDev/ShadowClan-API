import { Router, type Request, type Response } from 'express';
import ShadowWar from '../../models/ShadowWar';
import { handleError } from '../../helpers/http';
import { formatFor } from '../../helpers/swFormat';

const router = Router();

const SW_FIELDS = ['clan', 'date', 'format', 'enemyClan', 'result', 'battle', 'finalBattle', 'confirmed', 'declined'] as const;
function pickSW(body: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of SW_FIELDS) if (body[k] !== undefined) out[k] = body[k];
  if (out.enemyClan === '') out.enemyClan = null;
  return out;
}

const populate = (q: ReturnType<typeof ShadowWar.findById>) => q
  .populate('enemyClan').populate('confirmed')
  .populate('battle.exalted.group1.character').populate('battle.exalted.group2.character')
  .populate('battle.eminent.group1.character').populate('battle.eminent.group2.character')
  .populate('battle.famed.group1.character').populate('battle.famed.group2.character')
  .populate('battle.proud.group1.character').populate('battle.proud.group2.character');

router.get('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const page  = parseInt((req.query.page  as string) ?? '1', 10);
    const limit = parseInt((req.query.limit as string) ?? '10', 10);
    const total = await ShadowWar.countDocuments();
    const data  = await ShadowWar.find().sort({ date: -1 }).skip((page - 1) * limit).limit(limit).populate('enemyClan');
    res.status(200).json({ total, page, limit, pages: Math.ceil(total / limit), data });
  } catch (err) { handleError(res, err); }
});

router.get('/by-date', async (req: Request, res: Response): Promise<void> => {
  try {
    const dateStr = req.query.date as string;
    const start = new Date(dateStr + 'T00:00:00.000Z');
    const end   = new Date(dateStr + 'T23:59:59.999Z');
    const sw = await populate(ShadowWar.findOne({ date: { $gte: start, $lte: end } }) as ReturnType<typeof ShadowWar.findById>);
    if (!sw) { res.status(404).json({ message: 'Shadow War not found' }); return; }
    res.status(200).json(sw);
  } catch (err) { handleError(res, err); }
});

router.get('/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    const sw = await populate(ShadowWar.findById(req.params.id));
    if (!sw) { res.status(404).json({ message: 'Shadow War not found' }); return; }
    res.status(200).json(sw);
  } catch (err) { handleError(res, err); }
});

router.post('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const data = pickSW(req.body ?? {});
    if (data.format !== 'squads' && data.format !== 'unified') {
      data.format = formatFor('shadow_war', data.date ? new Date(data.date as string) : new Date());
    }
    const sw = new ShadowWar(data);
    await sw.save();
    res.status(201).json(sw);
  } catch (err) { handleError(res, err); }
});

router.patch('/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    const sw = await populate(ShadowWar.findById(req.params.id));
    if (!sw) { res.status(404).json({ message: 'Shadow War not found' }); return; }
    Object.assign(sw, pickSW(req.body ?? {}));
    const updated = await (sw as unknown as { save(): Promise<unknown> }).save();
    res.status(200).json(updated);
  } catch (err) {
    handleError(res, err);
  }
});

router.delete('/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    const deleted = await ShadowWar.findByIdAndDelete(req.params.id);
    if (!deleted) { res.status(404).json({ message: 'Shadow War not found' }); return; }
    res.status(200).json({ message: 'Shadow War deleted successfully' });
  } catch (err) { handleError(res, err); }
});

export default router;
