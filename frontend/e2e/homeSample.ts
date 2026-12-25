import { execFileSync } from 'node:child_process';

// Read only room layout and scene actions. Never load HA entity IDs, secrets or live state.
export function homeSample() {
  return JSON.parse(execFileSync('../backend/.venv/bin/python', ['-c', `
import json, yaml
from pathlib import Path
root = Path('../config.home')
config = yaml.safe_load((root/'devices.yaml').read_text())
scenes = yaml.safe_load((root/'scenes.yaml').read_text())['scenes']
devices = {}
names = dict(light_strip='桌沿灯带', monitor_light='屏幕灯', fan='风扇', purifier='空气净化器',
             light='主灯', pc_socket='电脑插座', temperature='温度',
             humidity='湿度', pm25='PM2.5', purifier_filter='滤芯剩余', tv='电视', speaker='音箱',
             presence='人体存在', motion='动态感应', camera='摄像头', illuminance='照度',
             pc_energy='电脑用电', moes_power='照明功率')
for alias, entry in config['devices'].items():
    key = alias.split('.')[-1]
    kind = entry['type']
    is_yinuo_light = alias == 'bedroom_yinuo.light'
    name = '彩灯' if is_yinuo_light else names.get(key, key.replace('bulb_', '顶灯 ').replace('moes_light_', '壁灯 '))
    device = dict(alias=alias, room=entry['room'], name=name, type=kind, available=True,
                  favorite=entry.get('favorite', False), protect_power=entry.get('protect_power', False),
                  actions=[], icon=None, options={})
    if kind in ('light', 'fan', 'switch'):
        device.update(on=is_yinuo_light or key in ('fan','purifier','monitor_light','light_strip','pc_socket'),
                      actions=['turn_on','turn_off','toggle'])
    if kind == 'fan':
        device.update(percentage=45, percentage_step=5, preset_modes=[], direction='forward', oscillating=False)
    if kind == 'light':
        rgb = [255,155,103] if is_yinuo_light else [98,210,255] if key == 'light_strip' else None
        device.update(brightness=65 if device['on'] else None, rgb=rgb, color_temp_k=None if rgb else 3500,
                      color_modes=['rgb'] if rgb else ['brightness'], min_color_temp_k=None, max_color_temp_k=None)
    if kind == 'sensor':
        value, unit = dict(temperature=(24.5,'°C'), humidity=(58,'%'),pm25=(8,'μg/m³'),
                           purifier_filter=(76,'%'),illuminance=(322,' lx')).get(key,(None,None))
        device.update(value=value,unit=unit,device_class=key)
    devices[alias]=device
print(json.dumps(dict(type='snapshot', ha_connected=True, devices=devices, rooms=config['rooms'], scenes=scenes, schedules=[])))
`], { encoding: 'utf8' }));
}
